import { FLEET_HEADERS, type FleetLinkRecord, type FleetRpcRequest, type FleetScope } from '@/shared/types/fleet';
import { asTaskOfMachine } from './activity';
import { FleetError } from './errors';
import { thisMachineId } from './identity';
import { mintFleetInternalToken } from './internalAuth';
import { verifiedLocalOrigin } from './localOrigin';
import { LONGEST_CALL_MS, patientFetch } from './patientFetch';
import { assertFleetScope, normalizeFleetPath } from './scopes';
import { urlOn } from './targetUrl';
import { hasNoBody, loopbackRequestHeaders, peerResponseHeaders, RELINK_PATH, RPC_MARK, UNLINK_PATH } from './wire';

/**
 * Runs a verified fleet call against this FLUJO itself over loopback, with `X-Flujo-Fleet-Internal` naming the
 * calling machine and the scopes its link grants, and hands back the answer as it streams (status, headers, body),
 * so chat streams, page assets and redirects reach the caller unchanged. The answer must start within the wait the
 * caller gave (`FleetRpcRequest.timeoutMs`) and a minute more: by then the caller has
 * given up, and the call stops instead of holding the open line it came through.
 */

const HEAD_GRACE_MS = 60_000;

export function answerStartsWithinMs(rpc: Pick<FleetRpcRequest, 'timeoutMs'>): number {
  return Math.min(LONGEST_CALL_MS, rpc.timeoutMs ?? LONGEST_CALL_MS) + HEAD_GRACE_MS;
}

export interface FleetDispatchHooks {
  /** The other machine said it removed the link. */
  onUnlinkNotice(link: FleetLinkRecord): Promise<void>;
  /** The other machine removed the link and wants it back. Returns what it may do here. */
  onRelink(link: FleetLinkRecord): Promise<FleetScope[]>;
  fetcher?: typeof fetch;
}

export async function runFleetRpc(rpc: FleetRpcRequest, link: FleetLinkRecord, signal: AbortSignal, hooks: FleetDispatchHooks): Promise<Response> {
  const method = rpc.method.toUpperCase();
  const run = () => runHere(rpc, method, link, signal, hooks);
  return rpc.background || method === 'GET' || method === 'HEAD' ? run() : asTaskOfMachine(run);
}

async function runHere(rpc: FleetRpcRequest, method: string, link: FleetLinkRecord, signal: AbortSignal, hooks: FleetDispatchHooks): Promise<Response> {
  if (method === 'POST' && rpc.path === UNLINK_PATH) {
    await hooks.onUnlinkNotice(link);
    return Response.json({ ok: true }, { headers: { [RPC_MARK]: rpc.id, 'cache-control': 'no-store' } });
  }
  if (method === 'POST' && rpc.path === RELINK_PATH) {
    return Response.json({ scopesGranted: await hooks.onRelink(link) }, { headers: { [RPC_MARK]: rpc.id, 'cache-control': 'no-store' } });
  }
  const path = normalizeFleetPath(rpc.path);
  assertFleetScope(method, path, link.scopesGranted);
  const fetcher = hooks.fetcher ?? patientFetch;
  const origin = await verifiedLocalOrigin(await thisMachineId(), fetcher);
  const headers = loopbackRequestHeaders(rpc.headers, origin);
  headers.set(FLEET_HEADERS.internal, await mintFleetInternalToken(link.machineId, link.scopesGranted));
  const body = rpc.body !== undefined && method !== 'GET' && method !== 'HEAD' ? Buffer.from(rpc.body, 'base64') : undefined;
  const late = new AbortController();
  const waitMs = answerStartsWithinMs(rpc);
  const timer = setTimeout(() => late.abort(), waitMs);
  timer.unref?.();
  let response: Response;
  try {
    response = await fetcher(urlOn(origin, path).href, { method, headers, body, redirect: 'manual', signal: AbortSignal.any([signal, late.signal]), cache: 'no-store' });
  } catch (error) {
    if (signal.aborted) throw FleetError.of('PEER_TIMEOUT', 'The call was cancelled by the machine that made it.');
    if (late.signal.aborted) {
      throw FleetError.of('PEER_TIMEOUT', 'This machine did not start answering before the machine that asked stopped waiting.', {
        detail: `${method} ${path.split('?')[0]} gave no answer within ${Math.round(waitMs / 1000)} seconds.`,
      });
    }
    throw FleetError.of('INTERNAL', 'FLUJO could not run the call on itself.', {
      detail: error instanceof Error ? error.message : String(error),
      action: 'Try again. If it keeps failing, restart FLUJO on this machine.',
    });
  } finally {
    clearTimeout(timer);
  }
  return new Response(hasNoBody(response.status) || method === 'HEAD' ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: peerResponseHeaders(response.headers, origin, rpc.id),
  });
}
