import { NextRequest, NextResponse } from 'next/server';
import { getExposureMode } from '@/utils/http/exposureMode';
import { isLocalRequest, isRequestHostAllowed } from '@/utils/http/localRequest';
import { isPublicApiPath, isPublicOpenAiPath, isPublicWellKnownPath } from '@/utils/http/publicApiAllowlist';
import { assertSnapshotBearer } from '@/backend/services/workspace/snapshotControlAuth';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { authorizeExecutionTransport } from '@/backend/execution/extensions';
import { resolveBundledFlujoWorkloadRequest } from '@/backend/services/security/bundledFlujoWorkload';
import {
  assertOwnerRequest, resolveOwnerRequest, isRemoteAvatarVoiceRequest, assertRemoteAvatarVoiceOrigin,
} from '@/backend/services/security/ownerAccess';
import { gateAccountRequest } from '@/backend/services/accounts/requestAccess';
import { checkFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { checkFleetRelayRequest } from '@/backend/services/fleet/relayTokens';
import { isFleetProtocolPath } from '@/backend/services/fleet/wire';
import { compatibilityErrorResponse, compatibilityMethodError } from '@/app/v1/_errors';

/**
 * Fail-closed localhost / DNS-rebinding origin guard for `/api/*` and `/v1/*`
 * (#142, extended to `/v1` in #143).
 *
 * FLUJO is a single-user, localhost-posture app. Several `/api/*` routes execute
 * shell commands, spawn child processes, read/delete arbitrary files, or hand
 * back decrypted secrets. Historically each such handler had to remember to call
 * `assertLocalRequest()` — an opt-in convention that leaked three times
 * (#131 → #139 → #141, each round catching routes forgotten the round before)
 * and still left routes unguarded (`/api/encryption/secure`,
 * `/api/local-models/*`).
 *
 * This proxy makes the guard SECURE-BY-DEFAULT: it runs the same pure
 * `isLocalRequest(host, origin)` check against EVERY `/api/:path*` and
 * `/v1/:path*` request and returns 403 unless the request is local. The only
 * exceptions to the same-Origin half are the small, explicit, reviewed sets of
 * protocol-public routes in `publicApiAllowlist.ts` (external webhooks + OAuth
 * redirect/flow via `isPublicApiPath`; the OpenAI surface
 * `/v1/chat/completions` + `/v1/models` via `isPublicOpenAiPath`). They still
 * pass the selected exposure mode's Host boundary. Any future
 * `/api` or `/v1` route is therefore fail-closed by construction — in
 * particular the internal `/v1/chat/conversations/**` control-plane
 * (list / respond-approve = RCE / PATCH / DELETE / debug / edit-state /
 * breakpoints) is now guarded centrally (#143). The highest-risk handlers
 * additionally keep their in-handler `assertLocalRequest` as defense-in-depth.
 *
 * An explicitly configured owner policy adds hashed, scoped API bearer
 * authentication. The durable policy is read independently by the Node proxy
 * and workspace handler boundary; neither trusts an identity header or globals
 * from the other runtime. Protocol exceptions retain their handler auth.
 *
 * OPTIONS/preflight: CORS preflight requests carry no credentials or body and
 * cannot themselves reach a sink, so we let `OPTIONS` pass through to avoid
 * confusing browser errors; the actual (non-OPTIONS) method is still blocked for
 * non-local callers, and CORS headers are tightened in `next.config.mjs`.
 */
async function guardedRequest(request: NextRequest): Promise<NextResponse> {
  const workload = await resolveBundledFlujoWorkloadRequest(request);
  if (workload.kind === 'denied') return new NextResponse(workload.response.body, {
    status: workload.response.status, headers: workload.response.headers,
  });
  if (workload.kind === 'authorized') {
    if (!isRequestHostAllowed(request.headers.get('host'))
        || !isLocalRequest(request.headers.get('host'), request.headers.get('origin'))) {
      return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
    }
    const denied = await workload.authorization.recheck();
    return denied ? new NextResponse(denied.body, { status: denied.status, headers: denied.headers }) : NextResponse.next();
  }
  // Let CORS preflight through; the real request is still guarded below.
  if (request.method === 'OPTIONS') {
    return NextResponse.next();
  }

  const { pathname } = request.nextUrl;

  // Optional trusted integrations may admit only their narrow execution surface.
  // The route authenticates again; proxy and handler need not share runtime state.
  const extensionResponse = authorizeExecutionTransport(request);
  if (extensionResponse !== undefined) return extensionResponse === null
    ? NextResponse.next()
    : new NextResponse(extensionResponse.body, { status: extensionResponse.status, headers: extensionResponse.headers });

  if (isWorkerMode()) {
    // Private owner provisioning is needed before MCP bootstrap can complete.
    // This narrow route authenticates independently again in its handler.
    if (/^\/api\/mcp\/servers\/[^/]+\/host-consent$/.test(pathname)
        && ['GET', 'POST', 'DELETE'].includes(request.method)) {
      const owner = await resolveOwnerRequest(request, ['control:admin', 'mcp:access', 'secrets:read'], { requireBearer: true });
      return owner.ok ? NextResponse.next() : new NextResponse(owner.response.body, {
        status: owner.response.status, headers: owner.response.headers,
      });
    }
    // Private network membership and a caller-supplied Host header are not
    // authentication. Every worker HTTP control/execution surface uses the
    // dedicated bearer, including the normally public OpenAI and MCP routes.
    const unauthorized = assertSnapshotBearer(request);
    if (unauthorized) return new NextResponse(unauthorized.body, {
      status: unauthorized.status, headers: unauthorized.headers,
    });
    return compatibilityMethodError(request) ?? NextResponse.next();
  }

  // Fleet protocol routes (#1883) are reached by linked machines from anywhere
  // and authenticate every request by its signature (or, for pairing, by the
  // invite proof); the card is public. They skip the exposure-mode Host check.
  if (isFleetProtocolPath(pathname)) return NextResponse.next();

  // The selected exposure mode is the outer boundary for every endpoint,
  // including the intentionally public webhook/OAuth/OpenAI surfaces.
  if (!isRequestHostAllowed(request.headers.get('host'))) {
    return new NextResponse(
      JSON.stringify({
        error: 'Forbidden: this endpoint is not available at this host.',
        code: getExposureMode() === 'localhost' ? 'ONLY_ITS_COMPUTER' : 'ADDRESS_NOT_OPEN',
      }),
      { status: 403, headers: { 'content-type': 'application/json' } },
    );
  }

  // A call a linked machine made through the fleet protocol runs here over
  // loopback with this install's fleet pass, limited to the link's scopes.
  const fleet = await checkFleetPrincipal(request);
  if (fleet.kind === 'refused') return new NextResponse(fleet.response.body, {
    status: fleet.response.status, headers: fleet.response.headers,
  });
  if (fleet.kind === 'fleet') return compatibilityMethodError(request) ?? NextResponse.next();

  // A model or tool server that "use here" made (#1884) calls this FLUJO's own
  // fleet relay over loopback with its relay token; the token is its only
  // credential, so owner sign-in and multi-user accounts do not apply to it.
  const relay = await checkFleetRelayRequest(request);
  if (relay.kind === 'refused') return new NextResponse(relay.response.body, {
    status: relay.response.status, headers: relay.response.headers,
  });
  if (relay.kind === 'relay') return compatibilityMethodError(request) ?? NextResponse.next();

  // Multi-user mode (opt-in, #574): people's own accounts replace the owner
  // policy. While it is off the gate answers `off` and nothing below changes.
  const accountGate = await gateAccountRequest(request);
  if (accountGate.kind === 'denied') return new NextResponse(accountGate.response.body, {
    status: accountGate.response.status, headers: accountGate.response.headers,
  });
  const multiUser = accountGate.kind === 'allowed';

  const ownerDenied = multiUser ? null : await assertOwnerRequest(request);
  if (ownerDenied) return new NextResponse(ownerDenied.body, {
    status: ownerDenied.status, headers: ownerDenied.headers,
  });

  const methodError = compatibilityMethodError(request);
  if (methodError) return methodError;

  // The private BFF may differ from this host. Only exact voice routes with a
  // strict workspace-bound voice principal and explicitly approved Origin pass.
  if (!multiUser && isRemoteAvatarVoiceRequest(request)) {
    const admitted = await resolveOwnerRequest(request, ['avatar:voice']);
    const denied = admitted.ok ? assertRemoteAvatarVoiceOrigin(request) : admitted.response;
    return denied ? new NextResponse(denied.body, { status: denied.status, headers: denied.headers }) : NextResponse.next();
  }

  // MCP routes retain their existing inline Origin guards outside worker mode.
  if (!pathname.startsWith('/api/') && !pathname.startsWith('/v1/') && !pathname.startsWith('/.well-known/')) return NextResponse.next();

  // Public protocol surfaces do not require a same-origin browser request, but
  // they still cannot escape the selected Localhost/Network/Public host scope.
  if (isPublicApiPath(pathname) || isPublicOpenAiPath(pathname) || isPublicWellKnownPath(pathname)) {
    return NextResponse.next();
  }

  const local = isLocalRequest(
    request.headers.get('host'),
    request.headers.get('origin'),
  );
  if (!local) {
    return new NextResponse(
      JSON.stringify({ error: 'Forbidden: this endpoint only accepts local requests.' }),
      { status: 403, headers: { 'content-type': 'application/json' } },
    );
  }

  return NextResponse.next();
}

export async function proxy(request: NextRequest): Promise<Response> {
  return compatibilityErrorResponse(request, await guardedRequest(request));
}

/** Scope the proxy to the `/api` and `/v1` surfaces (see matcher-scope note
 * in `publicApiAllowlist.ts`). `/v1/:path*` is guarded too (#143), with only the
 * protocol-public OpenAI endpoints identified via `isPublicOpenAiPath`.
 * MCP HTTP surfaces are also matched for worker bearer authentication; ordinary
 * local installations retain their existing inline local-request guards. */
export const config = {
  matcher: ['/api/:path*', '/v1/:path*', '/.well-known/agent-card.json', '/mcp-proxy/:path*', '/mcp-flows/:path*'],
};
