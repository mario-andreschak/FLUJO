import { FLEET_HEADERS, type FleetRpcReplyChunk, type FleetRpcRequest } from '@/shared/types/fleet';
import { readJsonBody } from '@/utils/http/jsonBody';
import { noteIncomingCall } from './activity';
import { machineAnswers, noteLinkSeen, passOn } from './client';
import { runFleetRpc } from './dispatch';
import { earlyAnswer, wantsEarlyAnswer } from './earlyAnswer';
import { FleetError } from './errors';
import { challengedCard } from './challenge';
import { thisMachineId } from './identity';
import { acceptReplyChunks, inboxRequestEncrypted, inboxRequestNamesCalls, inboxRequestRun, openInboxStream, wasNeverDelivered } from './inbox';
import { acceptPairRequest, acceptRelink, acceptUnlinkNotice } from './links';
import { isAway } from './reachReports';
import { verifyFleetRequest, type FleetSignatureHeaders } from './signing';
import { installState } from './store';
import { asksToConnectAgain, fleetProblemResponse, isFleetProblem, parseRpcRequest, UNDELIVERED_MARK, UNLINK_PATH } from './wire';

/**
 * The peer protocol behind `/api/fleet/protocol/*` (docs/features/fleet.md). These routes skip the exposure-mode
 * Host check and owner sign-in: the internet may reach them on a cloud FLUJO, and each authenticates by the caller's
 * signature (or, for pairing, by the invite proof). The card is public.
 */

const NO_STORE = { 'cache-control': 'no-store' };
const MAX_PAIR_BYTES = 64 * 1024;

/** A refusal the caller may answer by trying another route, also with a change, when the call never left here. */
function refusal(error: unknown): Response {
  const answer = fleetProblemResponse(error);
  if (wasNeverDelivered(error)) answer.headers.set(UNDELIVERED_MARK, '1');
  return answer;
}

function pathOf(request: Request): string {
  const url = new URL(request.url);
  return `${url.pathname}${url.search}`;
}

function signatureHeaders(request: Request): FleetSignatureHeaders {
  const read = (name: string) => request.headers.get(name) ?? '';
  return {
    [FLEET_HEADERS.from]: read(FLEET_HEADERS.from),
    [FLEET_HEADERS.to]: read(FLEET_HEADERS.to),
    [FLEET_HEADERS.time]: read(FLEET_HEADERS.time),
    [FLEET_HEADERS.nonce]: read(FLEET_HEADERS.nonce),
    [FLEET_HEADERS.signature]: read(FLEET_HEADERS.signature),
  };
}

/**
 * `GET /api/fleet/protocol/card`: this machine's public, self-signed card; with `?challenge=<nonce>&address=<origin>`
 * also a signature over both, so the caller knows this machine answers at that address.
 */
export async function handleCard(request: Request): Promise<Response> {
  try {
    return Response.json(await challengedCard(new URL(request.url)), { headers: NO_STORE });
  } catch (error) {
    return fleetProblemResponse(error);
  }
}

/** `POST /api/fleet/protocol/pair`: another machine links with an invite of this one. */
export async function handlePair(request: Request): Promise<Response> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_PAIR_BYTES) {
    return fleetProblemResponse(FleetError.of('INVALID_REQUEST', 'This link request is too large.'));
  }
  const body = await readJsonBody(request);
  if (!body.ok) return fleetProblemResponse(FleetError.of('INVALID_REQUEST', 'This link request is not readable.'));
  try {
    return Response.json(await acceptPairRequest(body.value), { headers: NO_STORE });
  } catch (error) {
    return fleetProblemResponse(error);
  }
}

const incomingRpc = () => installState<Map<string, Set<AbortController>>>('rpc-incoming', () => new Map());

export function endIncomingRpcFrom(machineId: string): void {
  const active = incomingRpc().get(machineId);
  if (!active) return;
  incomingRpc().delete(machineId);
  for (const controller of [...active]) controller.abort();
}

function trackIncomingRpc(machineId: string): { controller: AbortController; release: () => void } {
  const controller = new AbortController();
  const map = incomingRpc();
  let set = map.get(machineId);
  if (!set) {
    set = new Set();
    map.set(machineId, set);
  }
  set.add(controller);
  return {
    controller,
    release: () => {
      set.delete(controller);
      if (set.size === 0 && map.get(machineId) === set) map.delete(machineId);
    },
  };
}

function bindIncomingBody(response: Response, peerStop: AbortController | undefined, release: () => void): Response {
  if (!peerStop || !response.body) {
    release();
    return response;
  }
  const reader = response.body.getReader();
  let ended = false;
  let onAbort = () => undefined;
  const finish = () => {
    if (ended) return;
    ended = true;
    peerStop.signal.removeEventListener('abort', onAbort);
    release();
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        finish();
        void reader.cancel().catch(() => undefined);
        try { controller.close(); } catch { /* reader already closed */ }
      };
      if (peerStop.signal.aborted) {
        onAbort();
        return;
      }
      peerStop.signal.addEventListener('abort', onAbort, { once: true });
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (ended) return;
        if (next.done) {
          finish();
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      } catch (error) {
        if (ended) return;
        finish();
        throw error;
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  }, { highWaterMark: 2 });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/**
 * Runs `work` for the caller: as an early answer (earlyAnswer.ts) when it asked for one, which starts at once so no
 * proxy on the way gives up on a long call, else answering when the work does.
 */
async function answer(
  request: Request,
  rpc: FleetRpcRequest,
  peerId: string,
  work: (signal: AbortSignal) => Promise<Response>,
): Promise<Response> {
  const tracked = rpc.path === UNLINK_PATH ? undefined : trackIncomingRpc(peerId);
  const peerSignal = tracked ? AbortSignal.any([request.signal, tracked.controller.signal]) : request.signal;
  const release = tracked?.release ?? (() => undefined);
  if (!wantsEarlyAnswer(request)) {
    try {
      const response = await work(peerSignal);
      return bindIncomingBody(response, tracked?.controller, release);
    } catch (error) {
      release();
      throw error;
    }
  }
  const stop = new AbortController();
  const early = earlyAnswer(rpc.id, work(AbortSignal.any([peerSignal, stop.signal])), () => stop.abort());
  return bindIncomingBody(early, tracked?.controller, release);
}

/** `POST /api/fleet/protocol/rpc`: a signed call from a linked machine, run here, or passed on to a third machine. */
export async function handleRpc(request: Request): Promise<Response> {
  try {
    const text = await request.text();
    const verified = await verifyFleetRequest({ method: request.method, path: pathOf(request), headers: request.headers, body: text },
      { relay: true, takesUp: asksToConnectAgain(text) });
    const rpc = parseRpcRequest(text);
    const me = await thisMachineId();
    if (verified.to !== me) {
      if (rpc.relayTo !== verified.to) throw FleetError.of('INVALID_REQUEST', 'This call was meant for another machine.');
      return await answer(request, rpc, verified.from, signal => passOn(verified.to, { headers: signatureHeaders(request), body: text }, rpc, signal));
    }
    if (rpc.relayTo && rpc.relayTo !== me) throw FleetError.of('INVALID_REQUEST', 'This call names another machine to pass it to.');
    if (isAway(verified.link)) {
      void machineAnswers(verified.link).then(ok => { if (ok) noteLinkSeen(verified.link, 'direct'); }).catch(() => undefined);
    }
    if (!rpc.background) noteIncomingCall(verified.from);
    return await answer(request, rpc, verified.from, signal => runFleetRpc(rpc, verified.link, signal, { onUnlinkNotice: acceptUnlinkNotice, onRelink: acceptRelink }));
  } catch (error) {
    return refusal(error);
  }
}

/** `GET /api/fleet/protocol/inbox`: a linked machine that cannot be called keeps this open to receive calls. */
export async function handleInbox(request: Request): Promise<Response> {
  try {
    const verified = await verifyFleetRequest({ method: request.method, path: pathOf(request), headers: request.headers });
    noteLinkSeen(verified.link, 'reverse');
    const url = new URL(request.url);
    return openInboxStream(verified.from, request.signal, { encrypted: inboxRequestEncrypted(url), namesCalls: inboxRequestNamesCalls(url), run: inboxRequestRun(url) });
  } catch (error) {
    return fleetProblemResponse(error);
  }
}

function validChunk(value: unknown): value is FleetRpcReplyChunk {
  if (!value || typeof value !== 'object') return false;
  const chunk = value as Partial<FleetRpcReplyChunk>;
  return typeof chunk.id === 'string' && Number.isSafeInteger(chunk.seq) && (chunk.seq ?? -1) >= 0
    && (chunk.status === undefined || Number.isInteger(chunk.status))
    && (chunk.headers === undefined || (typeof chunk.headers === 'object' && chunk.headers !== null
      && Object.values(chunk.headers).every(item => typeof item === 'string')))
    && (chunk.data === undefined || typeof chunk.data === 'string')
    && (chunk.done === undefined || typeof chunk.done === 'boolean')
    && (chunk.problem === undefined || isFleetProblem(chunk.problem))
    && (chunk.undelivered === undefined || typeof chunk.undelivered === 'boolean');
}

/** `POST /api/fleet/protocol/reply`: pieces of answers to calls this machine sent through an inbox, and which of them are worked on. */
export async function handleReply(request: Request): Promise<Response> {
  try {
    const text = await request.text();
    const verified = await verifyFleetRequest({ method: request.method, path: pathOf(request), headers: request.headers, body: text });
    let chunks: unknown;
    let working: unknown;
    try {
      ({ chunks, working = [] } = JSON.parse(text) as { chunks?: unknown; working?: unknown });
    } catch {
      throw FleetError.of('INVALID_REQUEST', 'The answer pieces are not readable.');
    }
    if (!Array.isArray(chunks) || !chunks.every(validChunk)) throw FleetError.of('INVALID_REQUEST', 'The answer pieces are not complete.');
    if (!Array.isArray(working) || !working.every(id => typeof id === 'string')) throw FleetError.of('INVALID_REQUEST', 'The names of the calls are not readable.');
    const { unknown } = acceptReplyChunks(verified.from, chunks, working);
    const everyUnknown = chunks.length > 0 && chunks.every(chunk => unknown.includes(chunk.id));
    return Response.json({ unknown }, { status: everyUnknown ? 404 : 200, headers: NO_STORE });
  } catch (error) {
    return fleetProblemResponse(error);
  }
}

/** `POST /api/fleet/protocol/unlink`: the other machine removed the link. */
export async function handleUnlink(request: Request): Promise<Response> {
  try {
    const text = await request.text();
    const verified = await verifyFleetRequest({ method: request.method, path: pathOf(request), headers: request.headers, body: text });
    await acceptUnlinkNotice(verified.link);
    return Response.json({ ok: true }, { headers: NO_STORE });
  } catch (error) {
    return fleetProblemResponse(error);
  }
}
