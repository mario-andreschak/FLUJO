import {
  InvalidWorkspaceNameError,
  ensureWorkspaceDirs,
  normalizeWorkspaceName,
  runWithWorkspace,
  workspaceExists,
} from '@/utils/workspace';
import { isDiskFull } from '@/utils/transientFileRetry';
import { createLogger } from '@/utils/logger';
import { waitForWorkspaceLayoutReady } from '@/backend/services/workspace/layoutReadiness';
import { waitForWorkerRequestReady, isWorkerMode } from '@/backend/services/workspace/workerMode';
import { startupWaitFor } from '@/backend/services/workspace/startupWait';
import { authorizeExecutionTransport, withExecutionExtensionRoute, executionExtensionAdapter, hasExecutionExtensionContext } from '@/backend/execution/extensions';
import { assertOwnerRequest, isOwnerProtocolException, resolveOwnerRequest, type OwnerRequestAuthorization } from '@/backend/services/security/ownerAccess';
import { bindOwnerStream } from '@/backend/services/security/ownerStream';
import {
  resolveBundledFlujoWorkloadRequest,
  withBundledFlujoWorkloadAuthorization,
  assertBundledFlujoWorkloadCurrent,
  bindBundledFlujoWorkloadStream,
  BundledFlujoWorkloadError,
} from '@/backend/services/security/bundledFlujoWorkload';
import { isRequestHostAllowed, isLocalRequest } from '@/utils/http/localRequest';
import { assertSnapshotBearer } from '@/backend/services/workspace/snapshotControlAuth';
import { gateAccountRequest } from '@/backend/services/accounts/requestAccess';
import { runForAutomationStarter, runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { bindAccountStream } from '@/backend/services/accounts/stream';
import { runForCallerOf } from '@/backend/services/accounts/outsideCaller';
import { actingAsPerson, declaredLinkedMachine, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { checkFleetPrincipal, fleetAccountPrincipal } from '@/backend/services/fleet/internalAuth';
import { checkFleetRelayRequest } from '@/backend/services/fleet/relayTokens';
import { startsAiWork } from '@/backend/services/fleet/scopes';
import { fleetProblemResponse } from '@/backend/services/fleet/wire';
import { CALL_HEADER, runAsOwnCall } from '@/backend/services/model/ownRequests';
import type { AccountPrincipal, BackgroundActor } from '@/shared/types/accounts';
import { RefusedError, refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/_workspace');

/**
 * The single place the HTTP layer turns a request into a workspace (#406).
 *
 * Every workspace-sensitive route funnels through `withWorkspaceRoute`, so the
 * parse/default/validate rules exist exactly once instead of being re-derived
 * (and inconsistently mis-derived) per route. The contract is:
 *
 *   - no `workspace` at all  -> `default-workspace`, i.e. every pre-#406 client
 *                               keeps working unchanged against migrated data
 *   - syntactically invalid  -> 400, because the caller sent garbage
 *   - valid but nonexistent  -> 404, because workspaces are discovered from
 *                               disk and are never created implicitly by a
 *                               stateful request
 *
 * The selection is carried by AsyncLocalStorage for the duration of the handler,
 * so services called deeper in the stack resolve their own paths from it rather
 * than each route hand-concatenating workspace paths.
 */

/** Query parameter name. */
export const WORKSPACE_QUERY_PARAM = 'workspace';
/**
 * Header alternative. Useful for requests whose URL is awkward to rewrite (form
 * posts, EventSource-style clients, proxied calls); the query parameter always
 * wins when both are present.
 */
export const WORKSPACE_HEADER = 'x-flujo-workspace';

export class WorkspaceRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'WorkspaceRequestError';
  }
}

/**
 * Read and validate the requested workspace. Throws {@link WorkspaceRequestError}
 * with status 400 for a syntactically invalid name. Does NOT check existence —
 * see {@link resolveWorkspace}.
 */
export function parseWorkspaceParam(request: Request): string {
  let raw: string | null = null;
  try {
    raw = new URL(request.url).searchParams.get(WORKSPACE_QUERY_PARAM);
  } catch {
    // A relative/opaque URL (only really possible in tests) simply means "no
    // query parameter"; fall through to the header.
  }
  if (raw === null) raw = request.headers?.get?.(WORKSPACE_HEADER) ?? null;

  try {
    return normalizeWorkspaceName(raw);
  } catch (error) {
    if (error instanceof InvalidWorkspaceNameError) {
      throw new WorkspaceRequestError(
        `Invalid workspace name. Workspace names must match /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.`,
        400,
      );
    }
    throw error;
  }
}

/**
 * Parse, validate and confirm the workspace exists. 400 for a malformed name,
 * 404 for a well-formed name that has no directory on disk — a request must
 * never bring a workspace into existence as a side effect.
 */
export async function resolveWorkspace(request: Request, meant?: string): Promise<string> {
  const workspace = meant ?? parseWorkspaceParam(request);
  try {
    // Do not let a request observe the legacy root while startup is still
    // migrating it. Concurrent callers share the migration's in-flight promise,
    // and a request that arrives before startup began waits for it.
    await waitForWorkspaceLayoutReady(startupWaitFor(request));
  } catch (error) {
    log.error('Workspace layout is not ready; refusing workspace request', error);
    throw new WorkspaceRequestError(
      isDiskFull(error)
        ? 'The disk of this computer is full. Make some room; FLUJO goes on by itself.'
        : 'Workspace storage is temporarily unavailable while its layout is being prepared.',
      503,
    );
  }
  if (!(await workspaceExists(workspace))) {
    throw new WorkspaceRequestError(`Unknown workspace: ${workspace}`, 404, 'UNKNOWN_WORKSPACE');
  }
  return workspace;
}

function errorResponse(error: WorkspaceRequestError | RefusedError): Response {
  return new Response(JSON.stringify(refusalOf(error)), {
    status: error.status,
    headers: {
      'Content-Type': 'application/json',
      ...(error.status === 503 ? { 'Retry-After': '5' } : {}),
    },
  });
}

/**
 * Run `handler` with the request's workspace selected.
 *
 * Storage is revalidated on every selection so a replaced symlink/junction can
 * never turn into a cross-workspace read. Background services are initialized
 * for every discovered workspace by the process startup sweep; keeping that
 * heavyweight graph out of this wrapper is important because every route
 * imports it.
 */
export async function withWorkspace<T>(
  request: Request,
  handler: (workspace: string) => Promise<T>,
  meant?: string,
): Promise<T | Response> {
  let workspace: string;
  try {
    workspace = await resolveWorkspace(request, meant);
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return errorResponse(error);
    throw error;
  }

  return runWithWorkspace(workspace, async () => {
    // Filesystem validation is an isolation boundary, not optional service
    // startup. Re-check every selected workspace, including the default: the
    // process-lifetime migration memo cannot detect a subtree replaced with a
    // symlink/junction after startup.
    try {
      await ensureWorkspaceDirs(workspace);
    } catch (error) {
      log.error(`Workspace ${workspace} has an unsafe or unavailable storage layout`, error);
      return errorResponse(new WorkspaceRequestError(
        `Workspace storage is unavailable: ${workspace}`,
        503,
      ));
    }

    const workerUnavailable = await waitForWorkerRequestReady(request, workspace, startupWaitFor(request));
    if (workerUnavailable) return workerUnavailable;
    return handler(workspace);
  });
}

/** The production build refuses an address whose request may be missing, long after every other check passed. */
type RequestIsThere<A extends unknown[]> = A extends [] ? unknown
  : unknown extends A[0] ? unknown
    : undefined extends A[0] ? 'Write `request: Request` without a question mark: withWorkspaceRoute always hands a request over'
      : unknown;

/**
 * Wrap a Next.js route handler so it runs inside the requested workspace.
 *
 *   const GET_handler = async (request: NextRequest) => { ... };
 *   export const GET = withWorkspaceRoute(GET_handler);
 *
 * The handler itself is unchanged and keeps resolving paths through the ordinary
 * workspace-aware services.
 */
export function withWorkspaceRoute<A extends unknown[]>(
  handler: ((...args: A) => Promise<Response> | Response) & RequestIsThere<A>,
): (...args: A) => Promise<Response> {
  return async (...args: A): Promise<Response> => {
    const [request, ...rest]: unknown[] = args;
    // The handler receives the caller's own arguments, with only a missing
    // request filled in.
    const callHandler = async (first: unknown) => {
      try {
        return await runAsOwnCall(normalizedRequest.headers.get(CALL_HEADER), () => handler(...([first, ...rest] as A)));
      } catch (error) {
        if (error instanceof RefusedError) return errorResponse(error);
        throw error;
      }
    };
    // A number of route unit tests (and a few internal callers) invoke handlers
    // such as GET()/PUT() with no argument. Normalize before workspace parsing
    // so compatibility calls cannot crash at request.headers.
    const normalizedRequest = request instanceof Request
      ? request
      : new Request('http://localhost/');
    // Preserve lightweight request stubs used by route unit tests (for example
    // `{ json: async () => body }`) for the handler itself. Only workspace
    // parsing needs the normalized Fetch Request.
    const handlerRequest = request ?? normalizedRequest;
    // Handler admission repeats transport auth before even selecting storage.
    // Adapters still authenticate in withRoute; no caller-supplied identity is
    // substituted for their opaque execution authority.
    const transportRequest = (request ?? normalizedRequest) as Request;
    // A call FLUJO's tool server makes for a linked machine's work stays that machine's work (#1894).
    const declaredPeer = declaredLinkedMachine(transportRequest);
    const workload = await resolveBundledFlujoWorkloadRequest(normalizedRequest);
    if (workload.kind === 'denied') return workload.response;
    if (workload.kind === 'authorized') {
      // Workload credentials do not replace an execution adapter's authority.
      if (executionExtensionAdapter() || hasExecutionExtensionContext()) {
        return new Response(JSON.stringify({ error: 'Forbidden.' }), { status: 403 });
      }
      if (!isRequestHostAllowed(transportRequest.headers.get('host'))
          || !isLocalRequest(transportRequest.headers.get('host'), transportRequest.headers.get('origin'))) {
        return new Response(JSON.stringify({ error: 'Forbidden.' }), { status: 403 });
      }
      try {
        return await withBundledFlujoWorkloadAuthorization(workload.authorization, transportRequest, async () => {
          const selected = await withWorkspace(transportRequest, async workspace => {
            if (workspace !== workload.authorization.workspace) {
              return new Response(JSON.stringify({ error: 'Forbidden.' }), { status: 403 });
            }
            await assertBundledFlujoWorkloadCurrent(workload.authorization, transportRequest);
            return declaredPeer === undefined ? callHandler(handlerRequest) : runForLinkedMachine(declaredPeer, () => callHandler(handlerRequest));
          });
          await assertBundledFlujoWorkloadCurrent(workload.authorization, transportRequest);
          return selected instanceof Response
            ? bindBundledFlujoWorkloadStream(selected, workload.authorization, transportRequest.signal)
            : selected;
        });
      } catch (error) {
        if (error instanceof BundledFlujoWorkloadError) return error.response;
        throw error;
      }
    }
    const extensionResponse = authorizeExecutionTransport(transportRequest);
    if (extensionResponse) return extensionResponse;
    let ownerAuthorization: OwnerRequestAuthorization | undefined;
    let accountPrincipal: AccountPrincipal | null | undefined;
    let background: BackgroundActor | undefined;
    let meant: string | undefined;
    let fleetCall = false;
    let fleetPeer = declaredPeer;
    let relayCall = false;
    if (extensionResponse === undefined) {
      // A linked machine's call (#1883) arrives over loopback with this install's fleet pass, already checked
      // against the link's scopes. In multi-user mode it acts as the installation's first active admin.
      const fleet = await checkFleetPrincipal(transportRequest);
      if (fleet.kind === 'refused') return fleet.response;
      if (fleet.kind === 'fleet') {
        fleetCall = true;
        // A link that allows "impersonate" already acts as the person here: its work is never limited, and only the
        // AI work it starts is noted as that machine's.
        const { peerId, scopes } = fleet.principal;
        const asPerson = startsAiWork(transportRequest) ? actingAsPerson(peerId) : undefined;
        fleetPeer = scopes.includes('impersonate') ? declaredPeer ?? asPerson : peerId;
        try {
          const account = await fleetAccountPrincipal(fleet.principal);
          if (account.multiUser) accountPrincipal = account.principal;
        } catch (error) {
          return fleetProblemResponse(error);
        }
      } else {
        // A model or tool server made by "use here" (#1884) reaches the fleet relay with its own relay token.
        const relay = await checkFleetRelayRequest(transportRequest);
        if (relay.kind === 'refused') return relay.response;
        relayCall = relay.kind === 'relay';
      }
    }
    if (extensionResponse === undefined && !fleetCall && !relayCall) {
      // Multi-user mode (opt-in, #574) replaces the owner policy; while it is
      // off the gate answers `off` and the owner checks below run unchanged.
      const accountGate = await gateAccountRequest(transportRequest);
      if (accountGate.kind === 'denied') return accountGate.response;
      if (accountGate.kind === 'allowed') ({ principal: accountPrincipal, background, meant } = accountGate);
      else {
        const denied = isWorkerMode()
          ? assertSnapshotBearer(transportRequest)
          : await assertOwnerRequest(transportRequest);
        if (denied) return denied;
        if (!isWorkerMode() && process.env.FLUJO_OWNER_AUTH_FILE !== undefined
            && !isOwnerProtocolException(transportRequest)) {
          const resolved = await resolveOwnerRequest(transportRequest);
          if (!resolved.ok) return resolved.response;
          ownerAuthorization = resolved.authorization;
        }
      }
    }
    return withExecutionExtensionRoute((request ?? normalizedRequest) as Request, async (admittedRequest) => {
      const selected = await withWorkspace(admittedRequest, async () => {
        const handle = () => runForCallerOf(normalizedRequest, fleetCall || relayCall, () => callHandler(
          admittedRequest === (request ?? normalizedRequest) ? handlerRequest : admittedRequest,
        ));
        const peer = fleetPeer;
        const run = peer === undefined ? handle : () => runForLinkedMachine(peer, handle);
        if (accountPrincipal) return runWithAccountPrincipal(accountPrincipal, run);
        if (background) return runForAutomationStarter(background.startedBy, run);
        if (ownerAuthorization && admittedRequest.method === 'GET' && !isWorkerMode()) {
          const { withOriginalOwnerHistoryAccess } = await import('@/backend/services/originalOwner/history');
          return withOriginalOwnerHistoryAccess(admittedRequest, run);
        }
        return run();
      }, meant);
      if (fleetCall && selected instanceof Response) {
        return bindAccountStream(selected, transportRequest, transportRequest.signal,
          async () => (await checkFleetPrincipal(transportRequest)).kind === 'fleet');
      }
      if (relayCall && selected instanceof Response) {
        return bindAccountStream(selected, transportRequest, transportRequest.signal,
          async () => (await checkFleetRelayRequest(transportRequest)).kind === 'relay');
      }
      if (accountPrincipal !== undefined && selected instanceof Response) {
        return bindAccountStream(selected, transportRequest, transportRequest.signal);
      }
      return ownerAuthorization && selected instanceof Response
        ? await bindOwnerStream(selected, ownerAuthorization, transportRequest.signal)
        : selected;
    });
  };
}
