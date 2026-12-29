jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

import fs from 'node:fs/promises';
import { NextRequest } from 'next/server';
import { FLEET_HEADERS, type FleetLinkRecord, type FleetScope, type SignedFleetMachineCard } from '@/shared/types/fleet';
import { getThisMachine } from '@/backend/services/fleet/identity';
import {
  checkFleetPrincipal, forgetInternalKey, INTERNAL_TOKEN_TTL_MS, isFleetLoopbackRequest, mintFleetInternalToken, readFleetPrincipal,
} from '@/backend/services/fleet/internalAuth';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { accountsFilePath, mutateAccounts } from '@/backend/services/accounts/store';
import { proxy } from '@/proxy';
import { accountsFixture } from '../accounts/fixtures';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';

let peer: TestMachine, target: TestMachine;
let peerCard: SignedFleetMachineCard;

async function setLink(extra: Partial<FleetLinkRecord> = {}, scopes: FleetScope[] = ['read', 'models']): Promise<void> {
  await target.run(() => mutateLinks(() => ({
    links: [{
      machineId: peerCard.card.machineId, card: peerCard.card, scopesGranted: scopes, scopesHeld: [], pairedAt: new Date().toISOString(), ...extra,
    }],
    result: undefined,
  })));
}

function loopback(path: string, headers: Record<string, string> = {}, host = '127.0.0.1:4200'): Request {
  return new Request(`http://${host}${path}`, { headers: { host, ...headers } });
}

const token = (scopes: FleetScope[] = ['read', 'models', 'manage'], now = Date.now()) =>
  target.run(() => mintFleetInternalToken(peerCard.card.machineId, scopes, now));

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  [peer, target] = await Promise.all([makeMachine('peer'), makeMachine('target')]);
  peerCard = await peer.run(getThisMachine);
});

afterAll(async () => {
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  forgetInternalKey();
  await removeMachines();
});

beforeEach(() => setLink());

describe('the fleet pass on loopback calls', () => {
  it('names the calling machine with the scopes both the pass and the link allow', async () => {
    const pass = await token();
    expect(pass).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const principal = await target.run(() => readFleetPrincipal(loopback('/v1/models', { [FLEET_HEADERS.internal]: pass })));
    expect(principal).toEqual({ peerId: peerCard.card.machineId, scopes: ['models', 'read'] });
  });

  it('is refused from anywhere but this computer', async () => {
    const pass = await token();
    const header = { [FLEET_HEADERS.internal]: pass };
    expect(await target.run(() => readFleetPrincipal(loopback('/v1/models', header, 'flujo.example.com')))).toBeNull();
    expect(await target.run(() => readFleetPrincipal(loopback('/v1/models', { ...header, 'x-forwarded-for': '203.0.113.9' })))).toBeNull();
    expect(await target.run(() => readFleetPrincipal(loopback('/v1/models', { ...header, forwarded: 'for=203.0.113.9' })))).toBeNull();
    expect(await target.run(() => readFleetPrincipal(loopback('/v1/models', { ...header, origin: 'https://evil.example' })))).toBeNull();
    expect(isFleetLoopbackRequest(loopback('/v1/models', { 'x-forwarded-for': '127.0.0.1' }))).toBe(true);
    expect(isFleetLoopbackRequest(loopback('/v1/models', {}, '[::1]:4200'))).toBe(true);
  });

  it('is refused when expired, changed, made by another install, or the link is gone', async () => {
    const expired = await token(['read'], Date.now() - INTERNAL_TOKEN_TTL_MS - 1000);
    expect(await target.run(() => readFleetPrincipal(loopback('/', { [FLEET_HEADERS.internal]: expired })))).toBeNull();
    const pass = await token();
    const [prefix, payload, mac] = pass.split('.');
    const changed = `${prefix}.${Buffer.from(Buffer.from(payload, 'base64url').toString('utf8').replace('read', 'logins')).toString('base64url')}.${mac}`;
    expect(await target.run(() => readFleetPrincipal(loopback('/', { [FLEET_HEADERS.internal]: changed })))).toBeNull();
    const foreign = await peer.run(() => mintFleetInternalToken(peerCard.card.machineId, ['read']));
    expect(await target.run(() => readFleetPrincipal(loopback('/', { [FLEET_HEADERS.internal]: foreign })))).toBeNull();
    await setLink({ revokedAt: new Date().toISOString() });
    expect(await target.run(() => readFleetPrincipal(loopback('/', { [FLEET_HEADERS.internal]: pass })))).toBeNull();
  });

  it('checks the path against the scopes before any route runs', async () => {
    const pass = await token();
    expect((await target.run(() => checkFleetPrincipal(loopback('/v1/models')))).kind).toBe('none');
    expect((await target.run(() => checkFleetPrincipal(loopback('/v1/models', { [FLEET_HEADERS.internal]: pass })))).kind).toBe('fleet');
    const outside = await target.run(() => checkFleetPrincipal(loopback('/api/env', { [FLEET_HEADERS.internal]: pass })));
    expect(outside.kind).toBe('refused');
    if (outside.kind === 'refused') {
      expect(outside.response.status).toBe(403);
      expect((await outside.response.json()).problem.code).toBe('SCOPE_DENIED');
    }
    const broken = await target.run(() => checkFleetPrincipal(loopback('/v1/models', { [FLEET_HEADERS.internal]: 'v1.nope.nope' })));
    expect(broken.kind === 'refused' && broken.response.status).toBe(401);
  });

  it('waits like everybody else while the list of people of this FLUJO is missing', async () => {
    const pass = await token();
    const look = () => target.run(() => checkFleetPrincipal(loopback('/v1/models', { [FLEET_HEADERS.internal]: pass })));
    await target.run(() => mutateAccounts(() => accountsFixture()));
    expect((await look()).kind).toBe('fleet');
    const list = await target.run(async () => accountsFilePath());
    const kept = await fs.readFile(list);
    for (const file of [list, `${list}.bak`]) await fs.rm(file);
    const refused = await look();
    expect(refused.kind === 'refused' && (await refused.response.json()).problem.code).toBe('PEER_REFUSED');
    await fs.writeFile(list, kept);
    expect((await look()).kind).toBe('fleet');
    await target.run(() => mutateAccounts(accounts => ({ ...accounts!, enabled: false })));
  });
});

describe('src/proxy.ts and fleet calls', () => {
  const nextRequest = (url: string, headers: Record<string, string>, method = 'GET') => new NextRequest(url, { method, headers });
  const passed = (response: Response) => response.headers.get('x-middleware-next') === '1';

  it('lets the peer protocol through from any host', async () => {
    for (const path of ['/api/fleet/protocol/card', '/api/fleet/protocol/rpc', '/api/fleet/protocol/inbox', '/api/fleet/protocol/pair',
      '/api/fleet/protocol/reply', '/api/fleet/protocol/unlink']) {
      const response = await target.run(() => proxy(nextRequest(`https://pod-4200.proxy.example.net${path}`, { host: 'pod-4200.proxy.example.net' }, 'POST')));
      expect(passed(response)).toBe(true);
    }
  });

  it('keeps every other route behind the host check, fleet routes included', async () => {
    for (const path of ['/api/fleet/protocol/other', '/api/fleet', '/api/fleet/links', '/v1/models']) {
      const response = await target.run(() => proxy(nextRequest(`https://pod-4200.proxy.example.net${path}`, { host: 'pod-4200.proxy.example.net' })));
      expect(response.status).toBe(403);
    }
  });

  it('accepts a valid fleet pass on loopback, refuses a broken one, and changes nothing without one', async () => {
    const pass = await token();
    const ok = await target.run(() => proxy(nextRequest('http://127.0.0.1:4200/v1/models', { host: '127.0.0.1:4200', [FLEET_HEADERS.internal]: pass })));
    expect(passed(ok)).toBe(true);
    const outside = await target.run(() => proxy(nextRequest('http://127.0.0.1:4200/api/env', { host: '127.0.0.1:4200', [FLEET_HEADERS.internal]: pass })));
    expect(outside.status).toBe(403);
    const broken = await target.run(() => proxy(nextRequest('http://127.0.0.1:4200/v1/models', { host: '127.0.0.1:4200', [FLEET_HEADERS.internal]: 'v1.a.b' })));
    expect(broken.status).toBe(401);
    expect(broken.headers.get('x-flujo-fleet-problem')).toBe('SIGNATURE_REJECTED');
    const plain = await target.run(() => proxy(nextRequest('http://127.0.0.1:4200/api/env', { host: '127.0.0.1:4200' })));
    expect(passed(plain)).toBe(true);
    const crossSite = await target.run(() => proxy(nextRequest('http://127.0.0.1:4200/api/env', { host: '127.0.0.1:4200', origin: 'https://evil.example' })));
    expect(crossSite.status).toBe(403);
  });
});
