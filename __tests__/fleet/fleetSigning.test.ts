jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

import { performance } from 'node:perf_hooks';
import { OWN_DEVICE_SCOPES, type FleetLinkRecord, type SignedFleetMachineCard } from '@/shared/types/fleet';
import { FleetError } from '@/backend/services/fleet/errors';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { forgetFleetNonces, signFleetRequest, verifyFleetRequest } from '@/backend/services/fleet/signing';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';

const RPC = '/api/fleet/protocol/rpc';
let a: TestMachine, b: TestMachine, c: TestMachine;
let cardA: SignedFleetMachineCard, cardB: SignedFleetMachineCard;

async function storeLink(on: TestMachine, other: SignedFleetMachineCard, extra: Partial<FleetLinkRecord> = {}): Promise<void> {
  await on.run(() => mutateLinks(links => ({
    links: [...links.filter(link => link.machineId !== other.card.machineId), {
      machineId: other.card.machineId, card: other.card, scopesGranted: [...OWN_DEVICE_SCOPES], scopesHeld: [...OWN_DEVICE_SCOPES],
      pairedAt: new Date().toISOString(), ...extra,
    }],
    result: undefined,
  })));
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
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  [a, b, c] = await Promise.all([makeMachine('a'), makeMachine('b'), makeMachine('c')]);
  cardA = await a.run(getThisMachine);
  cardB = await b.run(getThisMachine);
  await storeLink(b, cardA);
  await storeLink(a, cardB);
});

afterAll(async () => {
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  await removeMachines();
});

beforeEach(() => forgetFleetNonces());

describe('signed fleet requests', () => {
  it('accepts a request signed by a linked machine and names the caller', async () => {
    const body = JSON.stringify({ hello: 'world' });
    const headers = await a.run(() => signFleetRequest({ method: 'POST', path: RPC, to: cardB.card.machineId, body }));
    const verified = await b.run(() => verifyFleetRequest({ method: 'POST', path: RPC, headers, body }));
    expect(verified.from).toBe(cardA.card.machineId);
    expect(verified.to).toBe(cardB.card.machineId);
    expect(verified.link.card.publicKey).toBe(cardA.card.publicKey);
  });

  it('reads the same headers from a Headers object', async () => {
    const headers = await a.run(() => signFleetRequest({ method: 'GET', path: '/api/fleet/protocol/inbox', to: cardB.card.machineId }));
    await expect(b.run(() => verifyFleetRequest({ method: 'GET', path: '/api/fleet/protocol/inbox', headers: new Headers(headers) })))
      .resolves.toMatchObject({ from: cardA.card.machineId });
  });

  it('refuses a changed body, method or path', async () => {
    const headers = await a.run(() => signFleetRequest({ method: 'POST', path: RPC, to: cardB.card.machineId, body: 'one' }));
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'POST', path: RPC, headers, body: 'two' })))).toBe('SIGNATURE_REJECTED');
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'PUT', path: RPC, headers, body: 'one' })))).toBe('SIGNATURE_REJECTED');
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'POST', path: `${RPC}?x=1`, headers, body: 'one' })))).toBe('SIGNATURE_REJECTED');
  });

  it('refuses a request without signature headers', async () => {
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'GET', path: RPC, headers: {} })))).toBe('SIGNATURE_REJECTED');
  });

  it('refuses a request meant for another machine unless it is passed on', async () => {
    const other = 'm_' + 'a'.repeat(26);
    const headers = await a.run(() => signFleetRequest({ method: 'POST', path: RPC, to: other, body: 'x' }));
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'POST', path: RPC, headers, body: 'x' })))).toBe('SIGNATURE_REJECTED');
    await expect(b.run(() => verifyFleetRequest({ method: 'POST', path: RPC, headers, body: 'x' }, { relay: true })))
      .resolves.toMatchObject({ to: other });
  });

  it('refuses a time more than five minutes away and names both times', async () => {
    const signedAt = Date.now() - 6 * 60_000;
    const headers = await a.run(() => signFleetRequest({ method: 'GET', path: RPC, to: cardB.card.machineId, now: signedAt }));
    const error = await b.run(() => verifyFleetRequest({ method: 'GET', path: RPC, headers })).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FleetError);
    expect((error as FleetError).problem.code).toBe('CLOCK_SKEW');
    expect((error as FleetError).problem.detail).toContain(new Date(signedAt).toISOString());
    const within = await a.run(() => signFleetRequest({ method: 'GET', path: RPC, to: cardB.card.machineId }));
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'GET', path: RPC, headers: within }, { now: Date.now() + 4 * 60_000 })))).toBe('OK');
  });

  it('refuses the same request twice', async () => {
    const headers = await a.run(() => signFleetRequest({ method: 'POST', path: RPC, to: cardB.card.machineId, body: 'once' }));
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'POST', path: RPC, headers, body: 'once' })))).toBe('OK');
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'POST', path: RPC, headers, body: 'once' })))).toBe('REPLAYED');
  });

  it('refuses a request signed before this FLUJO started, so one recorded before a restart cannot run again', async () => {
    const startedAt = performance.timeOrigin;
    const now = startedAt + 60_000;
    const recorded = await a.run(() => signFleetRequest({ method: 'POST', path: RPC, to: cardB.card.machineId, body: 'stop', now: startedAt - 60_000 }));
    const error = await b.run(() => verifyFleetRequest({ method: 'POST', path: RPC, headers: recorded, body: 'stop' }, { now })).catch((caught: unknown) => caught);
    expect((error as FleetError).problem).toMatchObject({ code: 'REPLAYED', message: expect.stringContaining('before this FLUJO started') });
    const fresh = await a.run(() => signFleetRequest({ method: 'POST', path: RPC, to: cardB.card.machineId, body: 'stop', now: startedAt + 30_000 }));
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'POST', path: RPC, headers: fresh, body: 'stop' }, { now })))).toBe('OK');
  });

  it('refuses a machine that is not linked', async () => {
    const headers = await c.run(() => signFleetRequest({ method: 'GET', path: RPC, to: cardB.card.machineId }));
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'GET', path: RPC, headers })))).toBe('NOT_LINKED');
  });

  it('refuses a machine whose link was removed', async () => {
    const cardC = await c.run(getThisMachine);
    await storeLink(b, cardC, { revokedAt: new Date().toISOString() });
    const headers = await c.run(() => signFleetRequest({ method: 'GET', path: RPC, to: cardB.card.machineId }));
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'GET', path: RPC, headers })))).toBe('LINK_REVOKED');
  });

  it('refuses a key that is not the linked one', async () => {
    const cardC = await c.run(getThisMachine);
    await storeLink(b, { ...cardC, card: { ...cardC.card, publicKey: cardA.card.publicKey } });
    const headers = await c.run(() => signFleetRequest({ method: 'GET', path: RPC, to: cardB.card.machineId }));
    expect(await codeOf(b.run(() => verifyFleetRequest({ method: 'GET', path: RPC, headers })))).toBe('SIGNATURE_REJECTED');
  });
});
