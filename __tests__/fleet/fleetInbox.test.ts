jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

import type { FleetLinkRecord, FleetMachineCard } from '@/shared/types/fleet';
import { noteOutgoingCall } from '@/backend/services/fleet/activity';
import { FleetError } from '@/backend/services/fleet/errors';
import {
  acceptReplyChunks, answeringCall, answeringThrough, hasOpenInbox, inboxPathFor, inboxRequestEncrypted, inboxRequestNamesCalls, inboxWanted, keeperBackoffMs, keeperOrder, openInboxStream,
  sendThroughInbox, wasNeverDelivered,
} from '@/backend/services/fleet/inbox';
import { FIRST_SIGN_MS, LONGEST_CALL_MS } from '@/backend/services/fleet/patientFetch';
import type { FleetSignatureHeaders } from '@/backend/services/fleet/signing';
import type { FleetRpcEnvelope } from '@/backend/services/fleet/wire';
import { waitUntil } from '../helpers/waitFor';
import { makeMachine, readFrames, removeMachines, type TestMachine } from './fleetMachines';

const PEER = 'm_' + 'b'.repeat(26);
let holder: TestMachine;
let calls = 0;

function envelope(): { envelope: FleetRpcEnvelope; id: string } {
  calls += 1;
  const id = `call-${calls}`;
  return { id, envelope: { headers: { 'x-flujo-fleet-from': PEER } as unknown as FleetSignatureHeaders, body: JSON.stringify({ id, method: 'GET', path: '/v1/models' }) } };
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof FleetError) return error.problem.code;
    throw error;
  }
  return 'OK';
}

beforeAll(async () => {
  holder = await makeMachine('holder');
});

afterAll(async () => {
  await removeMachines();
});

describe('holding an inbox', () => {
  it('fails at once when the machine keeps no inbox here', async () => {
    const other = 'm_' + 'c'.repeat(26);
    expect(await codeOf(holder.run(() => sendThroughInbox(other, envelope().envelope, { timeoutMs: LONGEST_CALL_MS })))).toBe('PEER_UNREACHABLE');
  });

  it('writes the call into the open inbox and builds the answer from pieces in any order', async () => {
    const stop = new AbortController();
    const stream = holder.run(() => openInboxStream(PEER, stop.signal));
    expect(holder.run(() => hasOpenInbox(PEER))).toBe(true);
    const { envelope: call, id } = envelope();
    const answer = holder.run(() => sendThroughInbox(PEER, call, { timeoutMs: LONGEST_CALL_MS }));
    const [frame] = await readFrames(stream.body!, 1);
    expect(JSON.parse(frame)).toEqual(call);
    const pieces = holder.run(() => acceptReplyChunks(PEER, [
      { id, seq: 2, data: Buffer.from(' world').toString('base64') },
      { id, seq: 3, done: true },
      { id, seq: 1, data: Buffer.from('hello').toString('base64') },
    ]));
    expect(pieces.unknown).toEqual([]);
    holder.run(() => acceptReplyChunks(PEER, [{ id, seq: 0, status: 201, headers: { 'x-test': 'yes', 'set-cookie': 'a=1\nb=2' } }]));
    const response = await answer;
    expect(response.status).toBe(201);
    expect(response.headers.get('x-test')).toBe('yes');
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(await response.text()).toBe('hello world');
    stop.abort();
  });

  it('passes a refusal of the answering machine back as its fleet problem', async () => {
    const stop = new AbortController();
    holder.run(() => openInboxStream(PEER, stop.signal));
    const { envelope: call, id } = envelope();
    const answer = holder.run(() => sendThroughInbox(PEER, call, { timeoutMs: LONGEST_CALL_MS }));
    holder.run(() => acceptReplyChunks(PEER, [{ id, seq: 0, problem: { code: 'SCOPE_DENIED', message: 'no', at: new Date().toISOString() } }]));
    expect(await codeOf(answer)).toBe('SCOPE_DENIED');
    stop.abort();
  });

  it('gives up with PEER_TIMEOUT when no answer starts in time', async () => {
    const stop = new AbortController();
    holder.run(() => openInboxStream(PEER, stop.signal));
    // eslint-disable-next-line flujo/test-waits-without-times -- giving up with PEER_TIMEOUT after timeoutMs is what is tested here
    expect(await codeOf(holder.run(() => sendThroughInbox(PEER, envelope().envelope, { timeoutMs: 50 })))).toBe('PEER_TIMEOUT');
    stop.abort();
  });

  it('reports answers nobody waits for, also when another machine sends them', async () => {
    const stop = new AbortController();
    holder.run(() => openInboxStream(PEER, stop.signal));
    const { envelope: call, id } = envelope();
    const answer = holder.run(() => sendThroughInbox(PEER, call, { timeoutMs: LONGEST_CALL_MS }));
    expect(holder.run(() => acceptReplyChunks(PEER, [{ id: 'gone', seq: 0, done: true }])).unknown).toEqual(['gone']);
    expect(holder.run(() => acceptReplyChunks('m_' + 'd'.repeat(26), [{ id, seq: 0, status: 200 }])).unknown).toEqual([id]);
    holder.run(() => acceptReplyChunks(PEER, [{ id, seq: 0, status: 204, done: true }]));
    expect((await answer).status).toBe(204);
    stop.abort();
  });

  it('holds a call for the next stream during the short gap between two', async () => {
    const first = new AbortController();
    holder.run(() => openInboxStream(PEER, first.signal));
    first.abort();
    expect(holder.run(() => hasOpenInbox(PEER))).toBe(true);
    const { envelope: call, id } = envelope();
    const answer = holder.run(() => sendThroughInbox(PEER, call, { timeoutMs: LONGEST_CALL_MS }));
    const next = new AbortController();
    const stream = holder.run(() => openInboxStream(PEER, next.signal));
    const [frame] = await readFrames(stream.body!, 1);
    expect(JSON.parse(frame).body).toContain(id);
    holder.run(() => acceptReplyChunks(PEER, [{ id, seq: 0, status: 200, done: true }]));
    expect((await answer).status).toBe(200);
    next.abort();
  });
});

describe('a call that is still worked on, or not any more', () => {
  const MINUTE = 60_000;
  let asking: TestMachine;
  let stop: AbortController;
  beforeEach(async () => {
    asking = await makeMachine('asking');
    jest.useFakeTimers();
    stop = new AbortController();
  });
  afterEach(() => {
    stop.abort();
    jest.useRealTimers();
  });

  /** The line is opened again every 45 seconds, as a machine does that is switched on. */
  async function keepLineOpen(forMs: number, namesCalls: boolean, eachTime: () => void = () => undefined): Promise<void> {
    for (let passed = 0; passed < forMs; passed += 45_000) {
      asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true, namesCalls }));
      eachTime();
      await jest.advanceTimersByTimeAsync(45_000);
    }
  }

  function ask(): { id: string; outcome: () => unknown } {
    const { envelope: call, id } = envelope();
    let outcome: unknown;
    void asking.run(() => sendThroughInbox(PEER, call, { timeoutMs: LONGEST_CALL_MS })).then(answer => { outcome = answer.status; }, error => { outcome = error; });
    return { id, outcome: () => outcome };
  }

  it('waits for hours while the machine names the call, and gives it up soon after the machine forgot it', async () => {
    asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true, namesCalls: true }));
    const { id, outcome } = ask();
    await keepLineOpen(6 * 60 * MINUTE, true, () => asking.run(() => acceptReplyChunks(PEER, [], [id])));
    expect(outcome()).toBeUndefined();
    await keepLineOpen(3 * MINUTE, true);
    expect(outcome()).toBeInstanceOf(FleetError);
    expect((outcome() as FleetError).problem).toMatchObject({ code: 'PEER_UNREACHABLE', detail: expect.stringContaining('2 minutes') });
  });

  it('gives an older FLUJO, which names no calls, 61 minutes to start its answer', async () => {
    asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true }));
    const { outcome } = ask();
    await keepLineOpen(FIRST_SIGN_MS - 2 * MINUTE, false);
    expect(outcome()).toBeUndefined();
    await keepLineOpen(5 * MINUTE, false);
    expect(outcome()).toBeInstanceOf(FleetError);
  });

  it('ends the calls of a FLUJO that was started again as soon as the new one opens its line', async () => {
    const killed = new AbortController();
    asking.run(() => openInboxStream(PEER, killed.signal, { encrypted: true, namesCalls: true, run: 'first' }));
    const before = ask();
    killed.abort();
    const meanwhile = ask();
    const stream = asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true, namesCalls: true, run: 'second' }));
    await jest.advanceTimersByTimeAsync(0);
    expect((before.outcome() as FleetError).problem).toMatchObject({ code: 'PEER_UNREACHABLE', detail: expect.stringContaining('started again') });
    expect((await readFrames(stream.body!, 1))[0]).toContain(meanwhile.id);
    expect(meanwhile.outcome()).toBeUndefined();
  });

  it('ends the calls of an earlier FLUJO also when its line is seen to be gone only after the new one opened its own', async () => {
    const cutOff = new AbortController();
    asking.run(() => openInboxStream(PEER, cutOff.signal, { encrypted: true, namesCalls: true, run: 'first' }));
    const before = ask();
    asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true, namesCalls: true, run: 'second' }));
    const now = ask();
    await jest.advanceTimersByTimeAsync(20_000);
    expect(before.outcome()).toBeUndefined();
    cutOff.abort();
    await jest.advanceTimersByTimeAsync(11_000);
    expect((before.outcome() as FleetError).problem).toMatchObject({ code: 'PEER_UNREACHABLE', detail: expect.stringContaining('started again') });
    expect(now.outcome()).toBeUndefined();
  });

  it('sends a call that was lost in a broken line again as soon as the next line opens, and only that one', async () => {
    const line = () => asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true, namesCalls: true, run: 'first' }));
    line();
    const [lost, atWork] = [ask(), ask()];
    asking.run(() => acceptReplyChunks(PEER, [], [atWork.id]));
    const next = line();
    const later = ask();
    const frames = await readFrames(next.body!, 2);
    expect(frames.map((frame) => (JSON.parse((JSON.parse(frame) as FleetRpcEnvelope).body) as { id: string }).id)).toEqual([lost.id, later.id]);
  });

  it('goes on waiting when the call it sent again had arrived the first time', async () => {
    const line = () => asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true, namesCalls: true, run: 'first' }));
    line();
    const { id, outcome } = ask();
    line();
    const problem = FleetError.of('REPLAYED', 'This request was already received once and is not run again.').problem;
    asking.run(() => acceptReplyChunks(PEER, [{ id, seq: 0, problem }]));
    await jest.advanceTimersByTimeAsync(0);
    expect(outcome()).toBeUndefined();
    asking.run(() => acceptReplyChunks(PEER, [{ id, seq: 0, status: 200, done: true }]));
    await jest.advanceTimersByTimeAsync(0);
    expect(outcome()).toBe(200);
  });

  it('keeps the calls of a second FLUJO on the same folder, and of one that only opens its line again', async () => {
    const other = new AbortController();
    asking.run(() => openInboxStream(PEER, other.signal, { encrypted: true, namesCalls: true, run: 'first' }));
    const { outcome } = ask();
    asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true, namesCalls: true, run: 'second' }));
    other.abort();
    asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true, namesCalls: true, run: 'first' }));
    asking.run(() => openInboxStream(PEER, stop.signal, { encrypted: true, namesCalls: true, run: 'second' }));
    await jest.advanceTimersByTimeAsync(11_000);
    expect(outcome()).toBeUndefined();
  });

  it('names every call it works on in one message, and stops the ones nobody waits for', async () => {
    const sent: unknown[] = [];
    const target = { machineId: PEER, address: 'https://holder.example.test' };
    const kept = new AbortController();
    const forgotten = new AbortController();
    const done = asking.run(() => ['kept', 'forgotten'].map((id, index) => answeringCall(id, target, [kept, forgotten][index], async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ unknown: ['forgotten'] });
    })));
    expect(asking.run(() => answeringThrough(PEER))).toBe(2);
    jest.advanceTimersByTime(15_000);
    jest.useRealTimers();
    await waitUntil(() => forgotten.signal.aborted, { waitingFor: 'the forgotten call to be stopped' });
    expect(sent).toEqual([{ chunks: [], working: ['kept', 'forgotten'] }]);
    expect(kept.signal.aborted).toBe(false);
    for (const end of done) end();
    expect(asking.run(() => answeringThrough(PEER))).toBe(0);
  });
});

describe('keys and logins on an open line', () => {
  const SECRET_PEER = 'm_' + 'f'.repeat(26);

  it('go only down a line the other machine opened over an encrypted route', async () => {
    const plain = new AbortController();
    holder.run(() => openInboxStream(SECRET_PEER, plain.signal, { encrypted: false }));
    expect(holder.run(() => hasOpenInbox(SECRET_PEER))).toBe(true);
    expect(holder.run(() => hasOpenInbox(SECRET_PEER, { encrypted: true }))).toBe(false);
    const refused = await holder.run(() => sendThroughInbox(SECRET_PEER, envelope().envelope, { timeoutMs: LONGEST_CALL_MS, need: { encrypted: true } }))
      .catch((caught: unknown) => caught);
    expect((refused as FleetError).problem).toMatchObject({ code: 'PEER_UNREACHABLE', message: expect.stringContaining('not encrypted') });
    expect(wasNeverDelivered(refused)).toBe(true);

    const safe = new AbortController();
    const stream = holder.run(() => openInboxStream(SECRET_PEER, safe.signal, { encrypted: true }));
    expect(holder.run(() => hasOpenInbox(SECRET_PEER, { encrypted: true }))).toBe(true);
    const { envelope: call, id } = envelope();
    const answer = holder.run(() => sendThroughInbox(SECRET_PEER, call, { timeoutMs: LONGEST_CALL_MS, need: { encrypted: true } }));
    const [frame] = await readFrames(stream.body!, 1);
    expect(JSON.parse(frame)).toEqual(call);
    holder.run(() => acceptReplyChunks(SECRET_PEER, [{ id, seq: 0, status: 200, done: true }]));
    expect((await answer).status).toBe(200);
    plain.abort();
    safe.abort();
  });

  it('a call the line never took is marked so another route may still carry a change', async () => {
    const unknown = 'm_' + 'g'.repeat(26);
    const error = await holder.run(() => sendThroughInbox(unknown, envelope().envelope, { timeoutMs: LONGEST_CALL_MS })).catch((caught: unknown) => caught);
    expect(wasNeverDelivered(error)).toBe(true);
    const stop = new AbortController();
    holder.run(() => openInboxStream(SECRET_PEER, stop.signal, { encrypted: true }));
    // eslint-disable-next-line flujo/test-waits-without-times -- giving up with PEER_TIMEOUT after timeoutMs is what is tested here
    const timedOut = await holder.run(() => sendThroughInbox(SECRET_PEER, envelope().envelope, { timeoutMs: 50 })).catch((caught: unknown) => caught);
    expect((timedOut as FleetError).problem.code).toBe('PEER_TIMEOUT');
    expect(wasNeverDelivered(timedOut)).toBe(false);
    stop.abort();
  });

  it('the keeper says in its signed path whether it reached the holder over an encrypted route', () => {
    expect(inboxPathFor('https://cloud.example.test')).toMatch(/^\/api\/fleet\/protocol\/inbox\?encrypted=1&working=1&run=/);
    expect(inboxPathFor('http://127.0.0.1:4200')).toBe(inboxPathFor('https://cloud.example.test'));
    expect(inboxPathFor('http://192.168.1.20:4210')).toMatch(/^\/api\/fleet\/protocol\/inbox\?working=1&run=/);
    expect(inboxRequestEncrypted(new URL('https://h.test/api/fleet/protocol/inbox?encrypted=1'))).toBe(true);
    expect(inboxRequestEncrypted(new URL('https://h.test/api/fleet/protocol/inbox'))).toBe(false);
  });

  it('the keeper tries encrypted addresses first and one that just failed last', () => {
    const lan = 'http://192.168.1.20:4210';
    const tunnel = 'https://home.trycloudflare.com';
    const tailnet = 'https://desk.tailnet.ts.net';
    const now = Date.now();
    expect(keeperOrder([lan, tunnel, tailnet], new Map(), now)).toEqual([tunnel, tailnet, lan]);
    expect(keeperOrder([lan, tunnel, tailnet], new Map([[tunnel, { failures: 1, until: now + 1000 }]]), now)).toEqual([tailnet, lan, tunnel]);
    expect(keeperOrder([lan, tunnel], new Map([[tunnel, { failures: 1, until: now - 1 }]]), now)).toEqual([tunnel, lan]);
  });
});

describe('keeping an inbox', () => {
  const me: FleetMachineCard = {
    protocol: 1, machineId: 'm_' + 'e'.repeat(26), publicKey: 'x', name: 'desktop', kind: 'desktop', flujoVersion: '1', platform: 'win32-x64',
    addresses: [], issuedAt: new Date().toISOString(),
  };
  const peer = (extra: Partial<FleetLinkRecord> = {}): FleetLinkRecord => ({
    machineId: PEER, card: { ...me, machineId: PEER, addresses: ['https://cloud.example.test'] }, scopesGranted: [], scopesHeld: [],
    pairedAt: new Date().toISOString(), ...extra,
  });

  it('opens one on a reachable machine when nobody can call this one', () => {
    expect(inboxWanted(peer(), me)).toBe(true);
    expect(inboxWanted(peer(), { ...me, addresses: ['https://desktop.example.test'] })).toBe(false);
    expect(inboxWanted(peer({ card: { ...me, machineId: PEER, addresses: [] } }), me)).toBe(false);
    expect(inboxWanted(peer({ revokedAt: new Date().toISOString() }), me)).toBe(false);
  });

  it('does not keep one open on a loopback machine from a loopback machine', () => {
    const local = peer({ card: { ...me, machineId: PEER, addresses: ['http://127.0.0.1:4300'] } });
    expect(inboxWanted(local, { ...me, addresses: ['http://127.0.0.1:4200'] })).toBe(false);
    expect(inboxWanted(local, me)).toBe(true);
  });

  it('keeps a sleep-when-idle machine only while it was used within its idle window', () => {
    const sleepy = peer({
      managed: {
        provider: 'fly', accountId: 'acc', providerMachineId: 'pm', resources: {}, size: { cpus: 1, memoryGb: 1, diskGb: 1 },
        power: 'sleep-when-idle', idleMinutes: 10, image: 'img', createdAt: new Date().toISOString(),
      },
    });
    expect(holder.run(() => inboxWanted(sleepy, me))).toBe(false);
    holder.run(() => noteOutgoingCall(PEER));
    expect(holder.run(() => inboxWanted(sleepy, me))).toBe(true);
    expect(holder.run(() => inboxWanted(sleepy, me, Date.now() + 11 * 60_000))).toBe(false);
  });

  it('keeps a machine whose card says it sleeps when idle only while it was used, also when another machine manages it', () => {
    const CLOUD = 'm_' + 'h'.repeat(26);
    const cloud = peer({ machineId: CLOUD, card: { ...me, machineId: CLOUD, addresses: ['https://cloud.example.test'], power: { mode: 'sleep-when-idle', idleMinutes: 5 } } });
    expect(holder.run(() => inboxWanted(cloud, me))).toBe(false);
    holder.run(() => noteOutgoingCall(CLOUD));
    expect(holder.run(() => inboxWanted(cloud, me))).toBe(true);
    expect(holder.run(() => inboxWanted(cloud, me, Date.now() + 6 * 60_000))).toBe(false);
    const alwaysOn = peer({ machineId: CLOUD, card: { ...me, machineId: CLOUD, addresses: ['https://cloud.example.test'], power: { mode: 'always-on', idleMinutes: 5 } } });
    expect(holder.run(() => inboxWanted(alwaysOn, me, Date.now() + 6 * 60_000))).toBe(true);
  });

  it('waits longer after each failure, at most two minutes', () => {
    expect([1, 2, 3, 4, 8, 20].map(keeperBackoffMs)).toEqual([1000, 2000, 4000, 8000, 120_000, 120_000]);
  });
});
