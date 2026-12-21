jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

import type { FleetLinkRecord, FleetMachineCard } from '@/shared/types/fleet';
import { noteOutgoingCall } from '@/backend/services/fleet/activity';
import { FleetError } from '@/backend/services/fleet/errors';
import {
  acceptReplyChunks, hasOpenInbox, inboxWanted, keeperBackoffMs, openInboxStream, sendThroughInbox,
} from '@/backend/services/fleet/inbox';
import type { FleetSignatureHeaders } from '@/backend/services/fleet/signing';
import type { FleetRpcEnvelope } from '@/backend/services/fleet/wire';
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
    expect(await codeOf(holder.run(() => sendThroughInbox(other, envelope().envelope, { timeoutMs: 1000 })))).toBe('PEER_UNREACHABLE');
  });

  it('writes the call into the open inbox and builds the answer from pieces in any order', async () => {
    const stop = new AbortController();
    const stream = holder.run(() => openInboxStream(PEER, stop.signal));
    expect(holder.run(() => hasOpenInbox(PEER))).toBe(true);
    const { envelope: call, id } = envelope();
    const answer = holder.run(() => sendThroughInbox(PEER, call, { timeoutMs: 2000 }));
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
    const answer = holder.run(() => sendThroughInbox(PEER, call, { timeoutMs: 2000 }));
    holder.run(() => acceptReplyChunks(PEER, [{ id, seq: 0, problem: { code: 'SCOPE_DENIED', message: 'no', at: new Date().toISOString() } }]));
    expect(await codeOf(answer)).toBe('SCOPE_DENIED');
    stop.abort();
  });

  it('gives up with PEER_TIMEOUT when no answer starts in time', async () => {
    const stop = new AbortController();
    holder.run(() => openInboxStream(PEER, stop.signal));
    expect(await codeOf(holder.run(() => sendThroughInbox(PEER, envelope().envelope, { timeoutMs: 50 })))).toBe('PEER_TIMEOUT');
    stop.abort();
  });

  it('reports answers nobody waits for, also when another machine sends them', async () => {
    const stop = new AbortController();
    holder.run(() => openInboxStream(PEER, stop.signal));
    const { envelope: call, id } = envelope();
    const answer = holder.run(() => sendThroughInbox(PEER, call, { timeoutMs: 2000 }));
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
    const answer = holder.run(() => sendThroughInbox(PEER, call, { timeoutMs: 2000 }));
    const next = new AbortController();
    const stream = holder.run(() => openInboxStream(PEER, next.signal));
    const [frame] = await readFrames(stream.body!, 1);
    expect(JSON.parse(frame).body).toContain(id);
    holder.run(() => acceptReplyChunks(PEER, [{ id, seq: 0, status: 200, done: true }]));
    expect((await answer).status).toBe(200);
    next.abort();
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

  it('waits longer after each failure, at most two minutes', () => {
    expect([1, 2, 3, 4, 8, 20].map(keeperBackoffMs)).toEqual([1000, 2000, 4000, 8000, 120_000, 120_000]);
  });
});
