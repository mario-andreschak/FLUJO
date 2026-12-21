import { FLEET_HEADERS, type FleetRpcReplyChunk, type FleetRpcRequest } from '@/shared/types/fleet';
import { readJsonBody } from '@/utils/http/jsonBody';
import { noteIncomingCall } from './activity';
import { noteLinkSeen } from './client';
import { runFleetRpc } from './dispatch';
import { FleetError } from './errors';
import { challengedCard } from './challenge';
import { thisMachineId } from './identity';
import {
  acceptReplyChunks, inboxRequestEncrypted, neverDelivered, openInboxStream, sendThroughInbox, UNDELIVERED_MARK, wasNeverDelivered,
} from './inbox';
import { acceptPairRequest, acceptUnlinkNotice } from './links';
import { LONGEST_CALL_MS } from './patientFetch';
import { carriesSecrets } from './routes';
import { verifyFleetRequest, type FleetSignatureHeaders } from './signing';
import { fleetProblemResponse, isFleetProblem, parseRpcRequest } from './wire';

/**
 * The peer protocol behind `/api/fleet/protocol/*` (docs/features/fleet.md). These routes skip the exposure-mode
 * Host check and owner sign-in: the internet may reach them on a cloud FLUJO, and each authenticates by the caller's
 * signature (or, for pairing, by the invite proof). The card is public.
 */

const NO_STORE = { 'cache-control': 'no-store' };
/** A relayed call from an older FLUJO, which does not say how long it waits, waits this long for its answer to start. */
const RELAY_FIRST_BYTE_MS = 5 * 60_000;
const MAX_PAIR_BYTES = 64 * 1024;

/** A relayed call waits as long as its caller does, at most an hour and a minute. */
function relayWaitMs(rpc: FleetRpcRequest): number {
  return Math.min(LONGEST_CALL_MS, rpc.timeoutMs ?? RELAY_FIRST_BYTE_MS);
}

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

/** `POST /api/fleet/protocol/rpc`: a signed call from a linked machine, run here, or passed on to a third machine. */
export async function handleRpc(request: Request): Promise<Response> {
  try {
    const text = await request.text();
    const verified = await verifyFleetRequest({ method: request.method, path: pathOf(request), headers: request.headers, body: text }, { relay: true });
    const rpc = parseRpcRequest(text);
    const me = await thisMachineId();
    if (verified.to !== me) {
      if (rpc.relayTo !== verified.to) throw FleetError.of('INVALID_REQUEST', 'This call was meant for another machine.');
      return await sendThroughInbox(verified.to, { headers: signatureHeaders(request), body: text }, {
        timeoutMs: relayWaitMs(rpc), signal: request.signal, need: { encrypted: carriesSecrets(rpc) },
      }).catch((error: unknown) => {
        if (!wasNeverDelivered(error)) throw error;
        throw neverDelivered(FleetError.of('PEER_UNREACHABLE', 'This machine cannot pass the call on: the machine it is for keeps no open line here that can take it.', {
          detail: `${verified.to}: ${(error as FleetError).problem.message}`,
        }));
      });
    }
    if (rpc.relayTo && rpc.relayTo !== me) throw FleetError.of('INVALID_REQUEST', 'This call names another machine to pass it to.');
    if (!rpc.background) noteIncomingCall(verified.from);
    return await runFleetRpc(rpc, verified.link, request.signal, { onUnlinkNotice: acceptUnlinkNotice });
  } catch (error) {
    return refusal(error);
  }
}

/** `GET /api/fleet/protocol/inbox`: a linked machine that cannot be called keeps this open to receive calls. */
export async function handleInbox(request: Request): Promise<Response> {
  try {
    const verified = await verifyFleetRequest({ method: request.method, path: pathOf(request), headers: request.headers });
    noteLinkSeen(verified.link, 'reverse');
    return openInboxStream(verified.from, request.signal, { encrypted: inboxRequestEncrypted(new URL(request.url)) });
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
    && (chunk.problem === undefined || isFleetProblem(chunk.problem));
}

/** `POST /api/fleet/protocol/reply`: pieces of answers to calls this machine sent through an inbox. */
export async function handleReply(request: Request): Promise<Response> {
  try {
    const text = await request.text();
    const verified = await verifyFleetRequest({ method: request.method, path: pathOf(request), headers: request.headers, body: text });
    let chunks: unknown;
    try {
      chunks = (JSON.parse(text) as { chunks?: unknown }).chunks;
    } catch {
      throw FleetError.of('INVALID_REQUEST', 'The answer pieces are not readable.');
    }
    if (!Array.isArray(chunks) || !chunks.every(validChunk)) throw FleetError.of('INVALID_REQUEST', 'The answer pieces are not complete.');
    const { unknown } = acceptReplyChunks(verified.from, chunks);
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
