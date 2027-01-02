import {
  WORKSPACE_NAME_PATTERN, type AccountPrincipal, type AccountsFile, type AccountUser, type BackgroundActor, type PeopleListProblem,
} from '@/shared/types/accounts';
import { createLogger } from '@/utils/logger';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { getInstallMode } from '@/utils/paths';
import { type AccessDenial, activeUser, decideBackgroundRouteAccess, decideRouteAccess, listAccessibleWorkspaces } from './access';
import { routeCapabilityFor } from './routeCapabilities';
import { RUN_SIGN_HEADER, runSignOpens, signedRequest } from './runSign';
import { AccountsDamagedError, accountsFilePath, loadAccountsForWork, loadAccountsState } from './store';
import { resolveSessionPrincipal } from './sessions';
import { scopesOfTokenFor, TOKEN_ONLY_USES } from './tokenRights';
import { hasBearerToken, resolveTokenPrincipal } from './tokens';
import { refusal } from '@/shared/refusal';

const log = createLogger('backend/services/accounts/requestAccess');

/**
 * The multi-user check for one HTTP request (#574). Both `src/proxy.ts` (every
 * `/api`, `/v1` and MCP request) and `withWorkspaceRoute` (before a handler
 * selects storage) ask it, so a route that skips one still meets the other.
 *
 * With multi-user mode off it answers `off` after one `stat` and the caller
 * keeps today's behaviour exactly. With the mode on, the person comes only
 * from the session cookie or an `Authorization: Bearer` API token; the
 * workspace named by the browser (query or `x-flujo-workspace` header) only
 * selects, and the access rules in `access.ts` decide. FLUJO's own tool server
 * shows the sign of the request it answers instead (`runSign.ts`): what an agent does for a program
 * counts as its person's, whatever the program's token opens. Another person's
 * workspace answers exactly like a workspace that does not exist.
 */

export type AccountGate =
  | { readonly kind: 'off' }
  | {
    readonly kind: 'allowed';
    /** `null` only for sign-in routes called while signed out, and for protocol routes. */
    readonly principal: AccountPrincipal | null;
    /** Set when FLUJO's own tool server asks for an automation or an agent, so nobody is signed in. */
    readonly background?: BackgroundActor;
    /** The workspace an API token means that named none. */
    readonly meant?: string;
  }
  | { readonly kind: 'denied'; readonly response: Response };

const DEFAULT_WORKSPACE = 'default-workspace';

/** The workspace a request names, read the same way as `parseWorkspaceParam` in `src/app/api/_workspace.ts`. */
function namedWorkspace(request: Request): string | undefined {
  let raw: string | null = null;
  try { raw = new URL(request.url).searchParams.get('workspace'); } catch { /* relative test URL */ }
  return (raw ?? request.headers.get('x-flujo-workspace')) || undefined;
}

function json(body: Record<string, unknown>, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

const DENIAL_MESSAGES: Readonly<Record<Exclude<AccessDenial, 'not-found'>, { error: string; code: string }>> = {
  'sign-in-required': { error: 'Sign in to continue.', code: 'ACCOUNT_SIGN_IN_REQUIRED' },
  'workspace-admin-required': { error: 'Only the owner of this workspace or an admin can do this.', code: 'WORKSPACE_ADMIN_REQUIRED' },
  'view-only': {
    error: 'You can look at this team workspace but not change or run anything in it. Ask a team owner to make you a member.',
    code: 'TEAM_VIEW_ONLY',
  },
  'host-access-required': {
    error: 'This runs programs or reads folders on the server computer. Only admins, or people an admin trusted with host access, can do it.',
    code: 'HOST_ACCESS_REQUIRED',
  },
  'admin-required': { error: 'Only an admin can change this.', code: 'ADMIN_REQUIRED' },
  'token-scope-missing': TOKEN_ONLY_USES,
  'owner-inactive': { error: 'The owner of this workspace is not active.', code: 'OWNER_INACTIVE' },
  'starter-lost-access': { error: 'The person who set this up no longer has access.', code: 'STARTER_LOST_ACCESS' },
};

/** Exactly what `withWorkspace` answers for a workspace that does not exist, so guessing reveals nothing. */
export function unknownWorkspaceResponse(workspace: string): Response {
  return new Response(JSON.stringify(refusal('UNKNOWN_WORKSPACE', `Unknown workspace: ${workspace}`)), {
    status: 404, headers: { 'Content-Type': 'application/json' },
  });
}

export function denialResponse(denial: AccessDenial, workspace: string): Response {
  if (denial === 'not-found') return unknownWorkspaceResponse(workspace);
  const message = DENIAL_MESSAGES[denial];
  const status = denial === 'sign-in-required' ? 401 : 403;
  return json(message, status, status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {});
}

/** Only the person at this computer may say how it goes on without the list of people. A container cannot tell who that is: there the terminal does it. */
export function isAtThisComputer(request: Request): boolean {
  return getInstallMode() !== 'container' && assertLocalRequest(request, { strictLoopback: true, thisComputerOnly: true }) === null;
}

/** What every door answers while the list of people is not there. Where the list lies is told only at this computer. */
export function accountsDamagedResponse(problem: PeopleListProblem, request?: Request): Response {
  return json({
    error: `${new AccountsDamagedError(problem).message} Open FLUJO on the computer it runs on: it says how the list comes back.`,
    code: 'ACCOUNTS_DAMAGED', problem, installMode: getInstallMode(),
    ...(request && isAtThisComputer(request) ? { listBelongsAt: accountsFilePath() } : {}),
  }, 503, { 'Retry-After': '30' });
}

/** The person behind the request (API token first, then the session cookie), or `null`. Never a claim from the request body or query. */
export async function resolveRequestPrincipal(request: Request, accounts: AccountsFile, now: number): Promise<AccountPrincipal | null> {
  if (hasBearerToken(request)) return resolveTokenPrincipal(request, accounts, now);
  return resolveSessionPrincipal(request, now);
}

export interface AccountRequestUser {
  readonly accounts: AccountsFile;
  readonly principal: AccountPrincipal | null;
  /** The active person behind the request, or `null` when signed out or no longer valid. */
  readonly user: AccountUser | null;
}

/**
 * For the account routes themselves: the accounts file and the person behind
 * the request, or `null` while multi-user mode is off. Throws for a damaged file.
 */
export async function accountRequestUser(request: Request, now = Date.now()): Promise<AccountRequestUser | null> {
  const state = await loadAccountsState();
  if (state.mode === 'damaged') throw new AccountsDamagedError(state.problem);
  if (state.mode === 'off') return null;
  const principal = await resolveRequestPrincipal(request, state.accounts, now);
  const user = activeUser(state.accounts, principal, now);
  return { accounts: state.accounts, principal: user ? principal : null, user };
}

let ownerPolicyNoticeShown = false;

function noticeOwnerPolicyIgnored(): void {
  if (ownerPolicyNoticeShown || process.env.FLUJO_OWNER_AUTH_FILE === undefined) return;
  ownerPolicyNoticeShown = true;
  log.info('Multi-user mode is on: people sign in with their own accounts and the owner policy (FLUJO_OWNER_AUTH_FILE) is not used.');
}

/** The workspaces an API token may open that named none, unless the usual one is among them. */
function meantWorkspaces(accounts: AccountsFile, principal: AccountPrincipal, now: number): readonly string[] {
  const own = listAccessibleWorkspaces(accounts, principal, Object.keys(accounts.workspaces), now);
  const names = typeof own === 'string' ? [] : own.map(({ workspace }) => workspace);
  return names.includes(DEFAULT_WORKSPACE) ? [] : names;
}

function whichWorkspaceResponse(names: readonly string[]): Response {
  return json({
    error: `Say which workspace you mean: add ?workspace=NAME to the address, or send the header x-flujo-workspace. Yours are: ${names.join(', ')}.`,
    code: 'WORKSPACE_NOT_NAMED',
    workspaces: names,
  }, 400);
}

/** Decide one request. See {@link AccountGate}. */
export async function gateAccountRequest(request: Request, now = Date.now()): Promise<AccountGate> {
  if (isWorkerMode()) return { kind: 'off' };
  const forEverybody = await loadAccountsState();
  if (forEverybody.mode === 'off') return { kind: 'off' };
  const sign = request.headers.get(RUN_SIGN_HEADER);
  const signed = sign === null ? undefined : signedRequest(sign);
  const state = signed ? await loadAccountsForWork() : forEverybody;
  if (state.mode === 'off') return { kind: 'off' };
  let pathname = '/';
  try { pathname = new URL(request.url).pathname; } catch { /* relative test URL */ }
  if (state.mode === 'damaged') {
    const saysHowItGoesOn = pathname === '/api/accounts/mode' && request.method === 'POST' && isAtThisComputer(request);
    return saysHowItGoesOn ? { kind: 'allowed', principal: null }
      : { kind: 'denied', response: accountsDamagedResponse(state.problem, request) };
  }
  noticeOwnerPolicyIgnored();
  const accounts = state.accounts;
  const route = routeCapabilityFor(pathname, request.method);
  const named = namedWorkspace(request);
  const wanted = named ?? DEFAULT_WORKSPACE;
  if (sign !== null && (!signed || !runSignOpens(route?.pattern))) return { kind: 'denied', response: denialResponse('sign-in-required', wanted) };
  if (signed && signed.workspace !== wanted) return { kind: 'denied', response: denialResponse('not-found', wanted) };
  if (signed?.actor.kind === 'background') {
    const allowed = decideBackgroundRouteAccess(accounts, signed.actor, wanted, { kind: route?.kind, workspaceAction: route?.workspaceAction ?? 'admin' }, now);
    return allowed.allowed ? { kind: 'allowed', principal: null, background: signed.actor }
      : { kind: 'denied', response: denialResponse(allowed.denial, wanted) };
  }
  const principal = signed ? signed.actor : await resolveRequestPrincipal(request, accounts, now);
  const isAboutWorkspace = route?.kind === 'workspace' || route?.kind === 'host';
  let meant: string | undefined;
  if (isAboutWorkspace && named === undefined && principal?.kind === 'api-token') {
    const own = meantWorkspaces(accounts, principal, now);
    if (own.length > 1) return { kind: 'denied', response: whichWorkspaceResponse(own) };
    meant = own[0];
  }
  const workspace = meant ?? wanted;
  const decision = decideRouteAccess(accounts, principal, {
    kind: route?.kind,
    workspace: isAboutWorkspace
      ? (WORKSPACE_NAME_PATTERN.test(workspace) ? workspace : `invalid:${workspace}`)
      : null,
    workspaceAction: route?.workspaceAction ?? 'admin',
    signedOutAllowed: route?.signedOutAllowed ?? false,
    requiredScopes: !signed && principal?.kind === 'api-token' ? scopesOfTokenFor(request) : [],
  }, now);
  if (!decision.allowed) return { kind: 'denied', response: denialResponse(decision.denial, workspace) };
  return { kind: 'allowed', principal: activeUser(accounts, principal, now) ? principal : null, meant };
}
