import { randomUUID } from 'node:crypto';
import type { FleetCardPower, FleetLinkRecord, FleetMachineCard, FleetRpcReplyChunk } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { FleetError, problemFrom } from './errors';
import { DEFAULT_IDLE_MINUTES, lastCallWith } from './activity';
import { encryptedHomeAddress, fleetAddressKind, isEncryptedRoute, isPlainHomeAddress, peerReachesUs } from './addressKinds';
import { fleetAddress } from './identity';
import { FIRST_SIGN_MS, type FleetFetch } from './patientFetch';
import { signFleetRequest } from './signing';
import { installState } from './store';
import { urlOn } from './targetUrl';
import {
  hasNoBody, headersToRecord, INBOX_PATH, problemInBody, recordToHeaders, REPLY_PATH, type FleetRpcEnvelope,
} from './wire';

const log = createLogger('backend/services/fleet/inbox');

/**
 * The reverse inbox (docs/features/fleet.md, "Transport"). A machine nobody can reach (a desktop behind NAT) keeps
 * `GET <peer>/api/fleet/protocol/inbox` open; the peer writes signed calls into it and the desktop posts the answer
 * back in pieces to `POST <peer>/api/fleet/protocol/reply`. The holder ends each inbox stream after 50 seconds
 * (RunPod's proxy cuts requests at 100), and the keeper opens the next one at once.
 *
 * A call to a machine without an inbox fails at once with PEER_UNREACHABLE; calls are only held for the few seconds
 * between two inbox streams and are never queued for later, so no change is replayed after a reconnect.
 *
 * The keeper says in the signed request whether it opened the stream over an encrypted route (https, or this
 * computer itself): `?encrypted=1`. Calls that can carry keys or logins only go down such a stream.
 *
 * An open line does not prove that a call is still worked on: the other FLUJO may have restarted. The keeper says
 * `working=1` in the same path and posts every 15 seconds which calls it is working on; a call it stops naming fails
 * after two minutes. An older FLUJO names none. The path also names the run of FLUJO that keeps the line (`run=`): when
 * a FLUJO that was just started opens its first line, the calls of the one before it are over at once, or as soon as the
 * last line of that one is seen to be gone.
 *
 * A line can break without a word, and what was written into it is lost. So when the same run opens its next line, every
 * call that showed no sign of life goes down that one again, unchanged: its signature lets it run only once.
 */

export const INBOX_WINDOW_MS = 50_000;
const INBOX_CLIENT_GUARD_MS = 60_000;
const KEEPALIVE_MS = 15_000;
/** How long after an inbox stream ended a new call still waits for the next one. */
const REOPEN_GRACE_MS = 10_000;
/** An answer in progress fails when its machine, or the call itself, has not been heard from for this long. */
const STALE_MS = 120_000;
const SWEEP_MS = 30_000;
const KEEPER_MAX_BACKOFF_MS = 120_000;
const REPLY_BATCH_BYTES = 512 * 1024;
const REPLY_BUFFER_BYTES = 8 * 1024 * 1024;

// ---------- Holding side: inboxes other machines keep open here ----------

/** What a call needs from the open line: calls that can carry keys or logins need one kept over an encrypted route. */
export interface InboxNeed {
  encrypted?: boolean;
}

interface InboxStream {
  encrypted: boolean;
  run?: string;
  send(frame: string): boolean;
  close(): void;
}

interface WrittenCall {
  frame: string;
  signedAt: number;
  encrypted: boolean;
}

interface QueuedCall extends WrittenCall {
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  sent(stream: InboxStream): void;
  fail(error: FleetError): void;
}

interface InboxState {
  streams: InboxStream[];
  queue: QueuedCall[];
  lastClosedAt: number;
  lastEncryptedClosedAt: number;
  lastHeardAt: number;
  /** The machine posts which calls it is working on. */
  namesCalls: boolean;
  /** Every run of FLUJO there that has kept a line here. */
  runs: Set<string>;
}

const undelivered = new WeakSet<FleetError>();

/** Marks `error` as proof the call never reached the other machine, so another route may still carry a change. */
export function neverDelivered(error: FleetError): FleetError {
  undelivered.add(error);
  return error;
}

export function wasNeverDelivered(error: unknown): boolean {
  return error instanceof FleetError && undelivered.has(error);
}

const fits = (encrypted: boolean, need: InboxNeed): boolean => encrypted || !need.encrypted;

interface PendingAnswer {
  peerId: string;
  call: WrittenCall;
  /** The other machine named the call, or answered it. */
  isHeardOf: boolean;
  isSentAgain: boolean;
  /** The run of FLUJO there that got the call; missing until one did. */
  takenBy?: { run?: string };
  /** Since the call was last heard of, counted by the sweep: time this computer slept is not silence of the other. */
  quietMs: number;
  nextSeq: number;
  early: Map<number, FleetRpcReplyChunk>;
  headDone: boolean;
  resolveHead(response: Response): void;
  rejectHead(error: unknown): void;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  cleanup(): void;
}

interface Holder {
  inboxes: Map<string, InboxState>;
  pending: Map<string, PendingAnswer>;
  sweep?: ReturnType<typeof setInterval>;
}

const holder = (): Holder => installState<Holder>('inbox-holder', () => ({ inboxes: new Map(), pending: new Map() }));

function inboxOf(holding: Holder, peerId: string): InboxState {
  const inboxes = holding.inboxes;
  let state = inboxes.get(peerId);
  if (!state) {
    state = { streams: [], queue: [], lastClosedAt: 0, lastEncryptedClosedAt: 0, lastHeardAt: 0, namesCalls: false, runs: new Set() };
    inboxes.set(peerId, state);
  }
  return state;
}

/** Whether `peerId` keeps an inbox here now that fits `need` (or did a moment ago, between two streams). */
export function hasOpenInbox(peerId: string, need: InboxNeed = {}, now = Date.now()): boolean {
  const state = holder().inboxes.get(peerId);
  if (!state) return false;
  const closedAt = need.encrypted ? state.lastEncryptedClosedAt : state.lastClosedAt;
  return state.streams.some(stream => fits(stream.encrypted, need)) || now - closedAt < REOPEN_GRACE_MS;
}

/** The machines that keep an open line here now (or did a moment ago, between two streams). */
export function inboxPeers(now = Date.now()): string[] {
  return [...holder().inboxes.keys()].filter(peerId => hasOpenInbox(peerId, {}, now));
}

/** When `peerId` last kept an inbox here (ms), or null. */
export function inboxLastHeardAt(peerId: string): number | null {
  const state = holder().inboxes.get(peerId);
  if (!state) return null;
  return state.streams.length > 0 ? Date.now() : state.lastHeardAt || null;
}

function rpcFrame(envelope: FleetRpcEnvelope): string {
  return `event: rpc\ndata: ${JSON.stringify(envelope)}\n\n`;
}

function deliver(state: InboxState, frame: string, need: InboxNeed): InboxStream | undefined {
  for (let index = state.streams.length - 1; index >= 0; index -= 1) {
    const stream = state.streams[index];
    if (fits(stream.encrypted, need) && stream.send(frame)) return stream;
  }
  return undefined;
}

function notPickedUp(detail?: string): FleetError {
  return neverDelivered(FleetError.of('PEER_UNREACHABLE', 'The other machine did not pick up the call.', detail ? { detail } : {}));
}

function flushQueue(state: InboxState, now = Date.now()): void {
  const waiting = state.queue.splice(0);
  for (const call of waiting) {
    if (call.expiresAt <= now) {
      clearTimeout(call.timer);
      call.fail(notPickedUp());
      continue;
    }
    const stream = deliver(state, call.frame, { encrypted: call.encrypted });
    if (stream) {
      clearTimeout(call.timer);
      call.sent(stream);
    } else {
      state.queue.push(call);
    }
  }
}

/** Whether a keeper said it opened its inbox over an encrypted route (`?encrypted=1` in the signed path). */
export function inboxRequestEncrypted(url: URL): boolean {
  return url.searchParams.get('encrypted') === '1';
}

/** The run of FLUJO that keeps the line (`?run=` in the signed path); an older one does not say. */
export function inboxRequestRun(url: URL): string | undefined {
  return url.searchParams.get('run') ?? undefined;
}

/** Whether a keeper said it posts which calls it is working on (`?working=1` in the signed path). */
export function inboxRequestNamesCalls(url: URL): boolean {
  return url.searchParams.get('working') === '1';
}

/** The FLUJO that was started last knows nothing of the calls an earlier run got whose lines are gone. */
function endCallsOfEarlierRuns(holding: Holder, peerId: string, state: InboxState): void {
  const hasLine = (run: string | undefined) => state.streams.some(stream => stream.run === run);
  for (const [id, pending] of holding.pending) {
    const { takenBy } = pending;
    if (pending.peerId !== peerId || !takenBy || hasLine(takenBy.run)) continue;
    fail(holding, id, pending, FleetError.of('PEER_UNREACHABLE', 'The other machine went away while answering.', {
      detail: `FLUJO was started again on ${peerId} while it worked on this call.`,
    }));
  }
}

/** What was written into a line that broke is lost; the machine runs a call that did arrive only once. */
function sendAgain(holding: Holder, peerId: string, stream: InboxStream): void {
  const lost = [...holding.pending.values()].filter(({ call, isHeardOf, takenBy, ...pending }) => pending.peerId === peerId && !isHeardOf
    && stream.run && takenBy?.run === stream.run && fits(stream.encrypted, call) && Date.now() - call.signedAt < STALE_MS);
  for (const pending of lost) {
    pending.isSentAgain = stream.send(pending.call.frame) || pending.isSentAgain;
  }
}

/** The SSE answer to a verified `GET /api/fleet/protocol/inbox` from `peerId`. */
export function openInboxStream(peerId: string, signal: AbortSignal, options: { encrypted: boolean; namesCalls?: boolean; run?: string } = { encrypted: false }): Response {
  const encoder = new TextEncoder();
  const holding = holder();
  const state = inboxOf(holding, peerId);
  const { run } = options;
  if (run && !state.runs.has(run)) {
    state.runs.add(run);
    endCallsOfEarlierRuns(holding, peerId, state);
  }
  state.namesCalls = options.namesCalls === true;
  let finished = false;
  let keepalive: ReturnType<typeof setInterval> | undefined;
  let window: ReturnType<typeof setTimeout> | undefined;
  let stream: InboxStream;
  let finish: () => void = () => undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = {
        encrypted: options.encrypted,
        run,
        send(frame) {
          if (finished) return false;
          try {
            controller.enqueue(encoder.encode(frame));
            return true;
          } catch {
            return false;
          }
        },
        close() {
          finish();
        },
      };
      finish = () => {
        if (finished) return;
        finished = true;
        clearInterval(keepalive);
        clearTimeout(window);
        signal.removeEventListener('abort', finish);
        state.streams = state.streams.filter(entry => entry !== stream);
        state.lastClosedAt = Date.now();
        if (stream.encrypted) state.lastEncryptedClosedAt = state.lastClosedAt;
        state.lastHeardAt = state.lastClosedAt;
        try { controller.close(); } catch { /* the reader already went away */ }
        setTimeout(() => {
          if (state.streams.some(entry => entry.run === [...state.runs].at(-1))) endCallsOfEarlierRuns(holding, peerId, state);
        }, REOPEN_GRACE_MS).unref();
      };
      state.streams.push(stream);
      state.lastHeardAt = Date.now();
      stream.send(': open\n\n');
      sendAgain(holding, peerId, stream);
      flushQueue(state);
      keepalive = setInterval(() => {
        state.lastHeardAt = Date.now();
        if (!stream.send(': ping\n\n')) finish();
      }, KEEPALIVE_MS);
      keepalive.unref?.();
      window = setTimeout(() => {
        stream.send('event: bye\ndata: {}\n\n');
        finish();
      }, INBOX_WINDOW_MS);
      window.unref?.();
      signal.addEventListener('abort', finish, { once: true });
    },
    cancel() {
      finish();
    },
  });
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
  });
}

/** How long nothing was heard of a call, when that is long enough to give it up. */
function silenceOf(pending: PendingAnswer, inbox: InboxState | undefined, now: number): number | undefined {
  const heard = inbox ? (inbox.streams.length > 0 ? now : inbox.lastHeardAt) : 0;
  if (now - heard >= STALE_MS) return STALE_MS;
  if (inbox?.namesCalls) return pending.quietMs >= STALE_MS ? STALE_MS : undefined;
  return !pending.headDone && pending.quietMs >= FIRST_SIGN_MS ? FIRST_SIGN_MS : undefined;
}

function startSweep(state: Holder): void {
  if (state.sweep) return;
  state.sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, pending] of state.pending) {
      pending.quietMs += SWEEP_MS;
      const silence = silenceOf(pending, state.inboxes.get(pending.peerId), now);
      if (silence === undefined) continue;
      const error = FleetError.of('PEER_UNREACHABLE', 'The other machine went away while answering.', {
        detail: `Nothing was heard of this call from ${pending.peerId} for ${silence / 60_000} minutes.`,
      });
      fail(state, id, pending, error);
    }
    for (const inbox of state.inboxes.values()) flushQueue(inbox, now);
    if (state.pending.size === 0 && [...state.inboxes.values()].every(inbox => inbox.queue.length === 0)) {
      clearInterval(state.sweep);
      state.sweep = undefined;
    }
  }, SWEEP_MS);
  state.sweep.unref?.();
}

function fail(state: Holder, id: string, pending: PendingAnswer, error: FleetError): void {
  state.pending.delete(id);
  pending.cleanup();
  if (!pending.headDone) pending.rejectHead(error);
  else {
    try { pending.controller?.error(error); } catch { /* the reader already went away */ }
  }
}

/**
 * Sends a signed call through `peerId`'s inbox here and resolves with the answer once its first piece arrives.
 * PEER_UNREACHABLE when the machine keeps no inbox here that fits `need` (or none picks the call up), marked as never
 * delivered; PEER_TIMEOUT when no answer starts within `timeoutMs`.
 */
export function sendThroughInbox(peerId: string, envelope: FleetRpcEnvelope, options: { timeoutMs: number; signal?: AbortSignal; need?: InboxNeed }): Promise<Response> {
  const state = holder();
  const inbox = state.inboxes.get(peerId);
  const now = Date.now();
  const need = options.need ?? {};
  if (!inbox || !hasOpenInbox(peerId, need, now)) {
    return Promise.reject(neverDelivered(FleetError.of('PEER_UNREACHABLE', need.encrypted && inbox && hasOpenInbox(peerId, {}, now)
      ? 'The open line to the other machine is not encrypted, so keys and logins are not sent down it.'
      : 'The other machine keeps no open line to this one right now.', {
      detail: inbox?.lastHeardAt ? `Last heard from ${new Date(inbox.lastHeardAt).toISOString()}.` : 'It has not connected since this FLUJO started.',
      action: 'Check that the other machine is switched on and FLUJO is running there.',
    })));
  }
  let parsedId: unknown;
  try {
    parsedId = (JSON.parse(envelope.body) as { id?: unknown }).id;
  } catch {
    return Promise.reject(FleetError.of('INVALID_REQUEST', 'The fleet call is not readable.'));
  }
  if (typeof parsedId !== 'string' || state.pending.has(parsedId)) {
    return Promise.reject(FleetError.of('INVALID_REQUEST', 'The fleet call has no usable id.'));
  }
  const id = parsedId;
  return new Promise<Response>((resolve, reject) => {
    const onAbort = () => {
      const pending = state.pending.get(id);
      if (pending) fail(state, id, pending, FleetError.of('PEER_TIMEOUT', 'The call was cancelled.'));
    };
    const timer = setTimeout(() => {
      const current = state.pending.get(id);
      if (current && !current.headDone) {
        fail(state, id, current, FleetError.of('PEER_TIMEOUT', 'The other machine did not answer in time.', {
          detail: `No answer within ${Math.round(options.timeoutMs / 1000)} seconds.`,
        }));
      }
    }, options.timeoutMs);
    const call: WrittenCall = { frame: rpcFrame(envelope), signedAt: now, encrypted: Boolean(need.encrypted) };
    const pending: PendingAnswer = {
      peerId,
      call,
      isHeardOf: false,
      isSentAgain: false,
      quietMs: 0,
      nextSeq: 0,
      early: new Map(),
      headDone: false,
      resolveHead: resolve,
      rejectHead: reject,
      cleanup() {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      },
    };
    state.pending.set(id, pending);
    startSweep(state);
    timer.unref?.();
    if (options.signal?.aborted) { onAbort(); return; }
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const sent = ({ run }: InboxStream) => { pending.takenBy = { run }; };
    const stream = deliver(inbox, call.frame, need);
    if (stream) sent(stream);
    else {
      const queued: QueuedCall = {
        ...call,
        expiresAt: now + REOPEN_GRACE_MS,
        timer: setTimeout(() => {
          inbox.queue = inbox.queue.filter(entry => entry !== queued);
          queued.fail(notPickedUp(`Its open line did not come back within ${REOPEN_GRACE_MS / 1000} seconds.`));
        }, REOPEN_GRACE_MS),
        sent,
        fail: error => {
          const current = state.pending.get(id);
          if (current) fail(state, id, current, error);
        },
      };
      queued.timer.unref?.();
      inbox.queue.push(queued);
    }
  });
}

function applyChunk(state: Holder, id: string, pending: PendingAnswer, chunk: FleetRpcReplyChunk): void {
  if (!pending.headDone) {
    if (chunk.problem) {
      const error = new FleetError(chunk.problem);
      fail(state, id, pending, chunk.undelivered ? neverDelivered(error) : error);
      return;
    }
    const status = typeof chunk.status === 'number' && chunk.status >= 100 && chunk.status <= 599 ? chunk.status : 502;
    const body = hasNoBody(status) ? null : new ReadableStream<Uint8Array>({
      start(controller) { pending.controller = controller; },
      cancel() {
        state.pending.delete(id);
        pending.cleanup();
      },
    });
    pending.headDone = true;
    pending.cleanup();
    pending.resolveHead(new Response(body, { status, headers: recordToHeaders(chunk.headers) }));
  } else if (chunk.problem) {
    fail(state, id, pending, new FleetError(chunk.problem));
    return;
  }
  if (chunk.data && pending.controller) {
    try { pending.controller.enqueue(Buffer.from(chunk.data, 'base64')); } catch { state.pending.delete(id); return; }
  }
  if (chunk.done) {
    state.pending.delete(id);
    try { pending.controller?.close(); } catch { /* the reader already went away */ }
  }
}

function hear(pending: PendingAnswer): void {
  pending.quietMs = 0;
  pending.isHeardOf = true;
}

/**
 * Pieces of answers posted by `from`, and the ids of the calls it is `working` on. Answers nobody waits for any more
 * (the caller gave up or went away) come back in `unknown`, so the answering machine stops producing them.
 */
export function acceptReplyChunks(from: string, chunks: FleetRpcReplyChunk[], working: string[] = []): { unknown: string[] } {
  const state = holder();
  const unknown: string[] = [];
  const inbox = state.inboxes.get(from);
  if (inbox) inbox.lastHeardAt = Date.now();
  for (const id of working) {
    const pending = state.pending.get(id);
    if (pending?.peerId === from) hear(pending);
    else unknown.push(id);
  }
  for (const chunk of chunks) {
    const pending = state.pending.get(chunk.id);
    if (!pending || pending.peerId !== from) {
      if (!unknown.includes(chunk.id)) unknown.push(chunk.id);
      continue;
    }
    if (pending.isSentAgain && chunk.problem?.code === 'REPLAYED') continue;
    hear(pending);
    if (chunk.seq < pending.nextSeq) continue;
    if (chunk.seq > pending.nextSeq) {
      pending.early.set(chunk.seq, chunk);
      continue;
    }
    let next: FleetRpcReplyChunk | undefined = chunk;
    while (next) {
      pending.nextSeq += 1;
      applyChunk(state, chunk.id, pending, next);
      if (!state.pending.has(chunk.id)) break;
      next = pending.early.get(pending.nextSeq);
      pending.early.delete(pending.nextSeq);
    }
  }
  return { unknown };
}

// ---------- Keeping side: inboxes this machine keeps open on reachable peers ----------

/**
 * Every address known for a peer: the provider's, the invite's, the card's, then the ones other linked machines told
 * about. Every FLUJO can use them, so these are the ones told to others.
 */
export function knownAddresses(link: FleetLinkRecord): string[] {
  const candidates = [link.managed?.url, link.address, ...link.card.addresses, ...(link.learnedAddresses ?? [])];
  return [...new Set(candidates.map(value => (value ? fleetAddress(value) : null)).filter((value): value is string => Boolean(value)))];
}

/**
 * The home-network addresses where the peer is called encrypted, with its own key. The first are on its card. Once
 * there are any, the plain ones its card does not know (the invite's, learned ones: a router, a container or a virtual
 * machine may pass its port on) are called encrypted too, since the peer answers both ways on one port.
 */
function encryptedHomeAddresses(link: FleetLinkRecord): string[] {
  const offered = (link.card.encryptedAddresses ?? [])
    .filter(address => fleetAddress(address) === address && fleetAddressKind(address) === 'network' && isEncryptedRoute(address));
  if (offered.length === 0) return [];
  const passedOn = knownAddresses(link).filter(address => isPlainHomeAddress(address) && !link.card.addresses.includes(address));
  return [...new Set([...offered, ...passedOn.map(encryptedHomeAddress)])];
}

/**
 * Addresses this machine can try for a peer. Each is checked as that machine before a signed call goes there
 * (routes.ts). Once the peer's signed card offers encrypted home-network addresses, only a plain one that the card
 * itself offers without an encrypted counterpart is still called plain.
 */
export function linkAddresses(link: FleetLinkRecord): string[] {
  const encrypted = encryptedHomeAddresses(link);
  return [...encrypted, ...knownAddresses(link).filter(address => !encrypted.includes(encryptedHomeAddress(address)))];
}

/** The key whoever answers at `address` has to prove, when the peer is called encrypted there without a public certificate. */
export function peerKeyAt(link: FleetLinkRecord, address: string): string | undefined {
  return encryptedHomeAddresses(link).includes(address) ? link.card.publicKey : undefined;
}

export { peerReachesUs };

/** How a machine runs: as this machine set it up when it manages it, else as the machine's own card says. */
export function powerOf(link: FleetLinkRecord): FleetCardPower | undefined {
  if (link.managed) return { mode: link.managed.power, idleMinutes: link.managed.idleMinutes };
  return link.card.power;
}

export function idleWindowMs(power: FleetCardPower): number {
  const minutes = Number.isFinite(power.idleMinutes) ? power.idleMinutes : DEFAULT_IDLE_MINUTES;
  return Math.max(1, minutes) * 60_000;
}

/**
 * An inbox is kept on a peer that has an address while it cannot reach this machine. A machine that sleeps when idle
 * (as this machine set it up, or as its own card says) only gets one while it was used within its idle window, or
 * while an answer to it is still on its way, so the open line never keeps it awake for nothing. A machine that
 * disconnected this one refuses the line until it wants this one back; that is how this machine hears of it.
 */
export function inboxWanted(link: FleetLinkRecord, me: FleetMachineCard, now = Date.now()): boolean {
  if (link.revokedAt && link.ended?.by !== 'there') return false;
  const peer = linkAddresses(link);
  if (peer.length === 0 || peerReachesUs(me.addresses, peer)) return false;
  if (answeringThrough(link.machineId) > 0) return true;
  const power = powerOf(link);
  if (power?.mode === 'sleep-when-idle') return now - lastCallWith(link.machineId) < idleWindowMs(power);
  return true;
}

export interface InboxKeeperDeps {
  fetcher: FleetFetch;
  /** Runs one call that arrived through the inbox and posts its answer to the holder. */
  handleCall(envelope: FleetRpcEnvelope, holder: ReplyTarget): Promise<void>;
  /** Re-reads whether the inbox is still wanted (the link may be gone or the machine idle). */
  stillWanted(machineId: string): Promise<{ wanted: boolean; link?: FleetLinkRecord }>;
  onConnected?(machineId: string): void;
  onProblem?(machineId: string, error: FleetError): void;
}

interface AnsweredCall { id: string; target: ReplyTarget; abort: AbortController }
interface Answering { calls: Set<AnsweredCall>; timer: ReturnType<typeof setInterval> }
interface Keepers { running: Map<string, AbortController>; answering: Map<string, Answering> }
const keepers = (): Keepers => installState<Keepers>('inbox-keepers', () => ({ running: new Map(), answering: new Map() }));

/** Calls that arrived through the open line on `machineId` and are still being answered. */
export function answeringThrough(machineId: string): number {
  return keepers().answering.get(machineId)?.calls.size ?? 0;
}

/** Tells the holder which of its calls are worked on here; the ones it no longer waits for are stopped. */
async function nameCalls(calls: AnsweredCall[], fetcher: FleetFetch): Promise<void> {
  const target = calls[calls.length - 1].target;
  const response = await postToHolder(target, { chunks: [], working: calls.map(call => call.id) }, fetcher, AbortSignal.timeout(KEEPALIVE_MS));
  if (response.status === 404 || response.status === 410) {
    for (const call of calls) call.abort.abort();
    return;
  }
  if (!response.ok) {
    if (response.status < 500) {
      const error = await problemOf(response);
      if (error.problem.code === 'LINK_REVOKED' || error.problem.code === 'NOT_LINKED') {
        for (const call of calls) call.abort.abort();
      }
    }
    return;
  }
  const { unknown = [] } = await response.json() as { unknown?: string[] };
  for (const call of calls) if (unknown.includes(call.id)) call.abort.abort();
}

/** Names a call to its holder every 15 seconds until the returned function is called; `abort` stops it when nobody waits for it. */
export function answeringCall(id: string, target: ReplyTarget, abort: AbortController, fetcher: FleetFetch): () => void {
  const { answering } = keepers();
  const call: AnsweredCall = { id, target, abort };
  let entry = answering.get(target.machineId);
  if (!entry) {
    const calls = new Set<AnsweredCall>();
    const timer = setInterval(() => {
      void nameCalls([...calls], fetcher).catch(error => log.debug(`${target.machineId} was not told which calls are worked on; the next try is in 15 seconds`, error));
    }, KEEPALIVE_MS);
    timer.unref?.();
    entry = { calls, timer };
    answering.set(target.machineId, entry);
  }
  const { calls, timer } = entry;
  calls.add(call);
  return () => {
    calls.delete(call);
    if (calls.size > 0) return;
    clearInterval(timer);
    answering.delete(target.machineId);
  };
}

/** The signed inbox path: whether the keeper reached the holder over an encrypted route, that it names the calls it works on, and which run of FLUJO it is. */
export function inboxPathFor(address: string): string {
  return `${INBOX_PATH}?${isEncryptedRoute(address) ? 'encrypted=1&' : ''}working=1&run=${installState('inbox-run', randomUUID)}`;
}

export function keeperBackoffMs(failures: number): number {
  return Math.min(KEEPER_MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, failures - 1));
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    timer.unref?.();
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

async function problemOf(response: Response): Promise<FleetError> {
  const text = await response.text().catch(() => '');
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* not JSON: the words go into the detail below */ }
  const problem = problemInBody(body);
  if (problem) return new FleetError(problem);
  return FleetError.of('PEER_REFUSED', 'The other machine refused the open line.', { detail: `${response.status}: ${text.slice(0, 300)}` });
}

/** Reads one inbox stream until the holder ends it, hands each call to `handleCall`. */
export async function readInboxOnce(link: FleetLinkRecord, address: string, deps: InboxKeeperDeps, signal: AbortSignal): Promise<void> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  const guard = setTimeout(stop, INBOX_CLIENT_GUARD_MS);
  guard.unref?.();
  const peerKey = peerKeyAt(link, address);
  try {
    const path = inboxPathFor(address);
    const headers = await signFleetRequest({ method: 'GET', path, to: link.machineId });
    let response: Response;
    try {
      response = await deps.fetcher(urlOn(address, path).href, { headers: { ...headers, accept: 'text/event-stream' }, signal: controller.signal, cache: 'no-store', peerKey });
    } catch (error) {
      throw FleetError.of('PEER_UNREACHABLE', 'The other machine cannot be reached.', { detail: `${address}: ${error instanceof Error ? error.message : String(error)}` });
    }
    if (!response.ok || !response.body) throw await problemOf(response);
    deps.onConnected?.(link.machineId);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      let next: ReadableStreamReadResult<string>;
      try {
        next = await reader.read();
      } catch {
        return;
      }
      if (next.done) return;
      buffer += next.value;
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');
        const event = /^event: (.+)$/m.exec(frame)?.[1];
        const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
        if (event === 'bye') return;
        if (event !== 'rpc' || !data) continue;
        let envelope: FleetRpcEnvelope;
        try {
          envelope = JSON.parse(data) as FleetRpcEnvelope;
        } catch {
          log.warn(`An unreadable call arrived through the inbox on ${link.machineId}; it is left out.`);
          continue;
        }
        void deps.handleCall(envelope, { machineId: link.machineId, address, peerKey }).catch(error => {
          log.warn(`A call through the inbox on ${link.machineId} failed`, error);
        });
      }
    }
  } finally {
    clearTimeout(guard);
    signal.removeEventListener('abort', stop);
  }
}

interface Resting { failures: number; until: number }

/**
 * The order the keeper tries a machine's addresses in: encrypted ones first (calls with keys or logins only use such
 * a line), and an address that failed a moment ago after the others, until its pause is over.
 */
export function keeperOrder(addresses: readonly string[], resting: ReadonlyMap<string, Resting>, now = Date.now()): string[] {
  const rank = (address: string) => ((resting.get(address)?.until ?? 0) > now ? 2 : 0) + (isEncryptedRoute(address) ? 0 : 1);
  return [...addresses].sort((a, b) => rank(a) - rank(b));
}

/** Keeps the inbox on `machineId` open while it is wanted; one keeper per machine. */
export function ensureInboxKeeper(machineId: string, deps: InboxKeeperDeps): void {
  const running = keepers().running;
  if (running.has(machineId)) return;
  const controller = new AbortController();
  running.set(machineId, controller);
  void (async () => {
    let failures = 0;
    const resting = new Map<string, Resting>();
    try {
      while (!controller.signal.aborted) {
        const { wanted, link } = await deps.stillWanted(machineId);
        if (!wanted || !link) return;
        const addresses = keeperOrder(linkAddresses(link), resting);
        let connected = false;
        let lastError: FleetError | undefined;
        for (const address of addresses) {
          try {
            await readInboxOnce(link, address, { ...deps, onConnected: id => { connected = true; resting.delete(address); deps.onConnected?.(id); } }, controller.signal);
            break;
          } catch (error) {
            lastError = error instanceof FleetError ? error : FleetError.of('PEER_UNREACHABLE', 'The other machine cannot be reached.', { detail: String(error) });
            if (connected) break;
            const count = (resting.get(address)?.failures ?? 0) + 1;
            resting.set(address, { failures: count, until: Date.now() + keeperBackoffMs(count) });
          }
        }
        if (connected) {
          failures = 0;
          continue;
        }
        failures += 1;
        if (lastError) deps.onProblem?.(machineId, lastError);
        await wait(keeperBackoffMs(failures), controller.signal);
      }
    } catch (error) {
      deps.onProblem?.(machineId, error instanceof FleetError ? error : FleetError.of('INTERNAL', 'The open line to the other machine stopped.', { detail: String(error) }));
    } finally {
      if (running.get(machineId) === controller) running.delete(machineId);
    }
  })();
}

export function stopInboxKeeper(machineId: string): void {
  const running = keepers().running;
  running.get(machineId)?.abort();
  running.delete(machineId);
}

export function endInboxForPeer(machineId: string): void {
  const revoked = FleetError.of('LINK_REVOKED', 'The machine was disconnected.', {
    action: 'Connect the machine again on the page Machines.',
  });
  const holding = holder();
  const inbox = holding.inboxes.get(machineId);
  if (inbox) {
    for (const call of inbox.queue.splice(0)) {
      clearTimeout(call.timer);
      call.fail(revoked);
    }
    for (const stream of [...inbox.streams]) stream.close();
    inbox.lastClosedAt = 0;
    inbox.lastEncryptedClosedAt = 0;
  }
  for (const [id, pending] of [...holding.pending]) {
    if (pending.peerId === machineId) fail(holding, id, pending, revoked);
  }
  stopInboxKeeper(machineId);
  const answering = keepers().answering.get(machineId);
  if (answering) {
    clearInterval(answering.timer);
    keepers().answering.delete(machineId);
    for (const call of [...answering.calls]) call.abort.abort();
    answering.calls.clear();
  }
}

export function runningInboxKeepers(): string[] {
  return [...keepers().running.keys()];
}

// ---------- Posting an answer back to the holder ----------

export interface ReplyTarget {
  machineId: string;
  address: string;
  /** `peerKeyAt` this address. */
  peerKey?: string;
}

async function postToHolder(target: ReplyTarget, message: { chunks: FleetRpcReplyChunk[]; working?: string[] }, fetcher: FleetFetch, signal?: AbortSignal): Promise<Response> {
  const body = JSON.stringify(message);
  const headers = await signFleetRequest({ method: 'POST', path: REPLY_PATH, to: target.machineId, body });
  return fetcher(urlOn(target.address, REPLY_PATH).href, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body, cache: 'no-store', peerKey: target.peerKey, signal,
  });
}

/** Posts answer pieces to the holder; false when nobody waits for this answer any more. Retries short network failures. */
export async function postReplyChunks(target: ReplyTarget, chunks: FleetRpcReplyChunk[], fetcher: FleetFetch): Promise<boolean> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise(resolve => { setTimeout(resolve, [0, 200, 1000, 3000][attempt]).unref?.(); });
    try {
      const response = await postToHolder(target, { chunks }, fetcher);
      if (response.status === 404 || response.status === 410) return false;
      if (response.ok) {
        const answer = await response.json().catch(() => ({})) as { unknown?: string[] };
        return !(answer.unknown ?? []).length;
      }
      if (response.status < 500) throw await problemOf(response);
      lastError = new Error(`${response.status}`);
    } catch (error) {
      if (error instanceof FleetError) throw error;
      lastError = error;
    }
  }
  throw FleetError.of('PEER_UNREACHABLE', 'The answer could not be sent back to the other machine.', {
    detail: lastError instanceof Error ? lastError.message : String(lastError),
  });
}

/** Streams `response` back to the holder in pieces, reading ahead at most 8 MB; stops when the caller went away. */
export async function streamReply(id: string, response: Response, target: ReplyTarget, fetcher: FleetFetch, abort: AbortController): Promise<void> {
  let seq = 0;
  const first: FleetRpcReplyChunk = { id, seq: seq++, status: response.status, headers: headersToRecord(response.headers) };
  if (!response.body) {
    await postReplyChunks(target, [{ ...first, done: true }], fetcher);
    return;
  }
  const reader = response.body.getReader();
  const queue: Buffer[] = [];
  let queued = 0;
  let ended = false;
  let failed: unknown;
  let wake: (() => void) | undefined;
  let drain: (() => void) | undefined;
  const nudge = () => { const resolve = wake; wake = undefined; resolve?.(); };
  const reading = (async () => {
    try {
      for (;;) {
        if (queued > REPLY_BUFFER_BYTES) await new Promise<void>(resolve => { drain = resolve; });
        const { done, value } = await reader.read();
        if (done) break;
        queue.push(Buffer.from(value));
        queued += value.byteLength;
        nudge();
      }
    } catch (error) {
      failed = error;
    } finally {
      ended = true;
      nudge();
    }
  })();
  const stop = async () => {
    abort.abort();
    await reader.cancel().catch(() => undefined);
    const resolve = drain; drain = undefined; resolve?.();
  };
  try {
    if (!await postReplyChunks(target, [first], fetcher)) { await stop(); return; }
    for (;;) {
      if (queue.length === 0 && !ended) await new Promise<void>(resolve => { wake = resolve; if (queue.length > 0 || ended) nudge(); });
      const batch: Buffer[] = [];
      let size = 0;
      while (queue.length > 0 && size < REPLY_BATCH_BYTES) {
        const piece = queue.shift()!;
        batch.push(piece);
        size += piece.byteLength;
      }
      queued -= size;
      if (queued <= REPLY_BUFFER_BYTES) { const resolve = drain; drain = undefined; resolve?.(); }
      const chunks: FleetRpcReplyChunk[] = [];
      if (size > 0) chunks.push({ id, seq: seq++, data: Buffer.concat(batch).toString('base64') });
      const finished = ended && queue.length === 0;
      if (finished) chunks.push(failed ? { id, seq: seq++, problem: problemFrom(failed) } : { id, seq: seq++, done: true });
      if (chunks.length > 0 && !await postReplyChunks(target, chunks, fetcher)) { await stop(); return; }
      if (finished) return;
    }
  } catch (error) {
    await stop();
    throw error;
  } finally {
    await reading;
  }
}
