jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

import fs from 'node:fs/promises';
import path from 'node:path';
import { buildFleetInviteLink, parseFleetInviteLink } from '@/shared/types/fleet';
import { FleetError } from '@/backend/services/fleet/errors';
import { fingerprint, getThisMachine } from '@/backend/services/fleet/identity';
import {
  acceptInviteProof, createInvite, inviteLinkFor, newInviteCode, openInviteCount, pairProof, parseInviteLink, registerJoinInvite,
} from '@/backend/services/fleet/invites';
import { FINGERPRINT_WORDS } from '@/backend/services/fleet/words';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';

const CALLER_CARD = '{"card":"of the caller"}';
let b: TestMachine;
let me: string;

const proofFor = (code: string) => pairProof(code, CALLER_CARD, me);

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
  b = await makeMachine('invites');
  me = (await b.run(getThisMachine)).card.machineId;
});

afterAll(async () => {
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  await removeMachines();
});

describe('fleet invites', () => {
  it('makes a 128-bit code, a link that carries it and the machine, and four words', async () => {
    const invite = await b.run(() => createInvite({ address: 'https://b.example.test' }));
    expect(invite.code).toMatch(/^[a-z2-7]{26}$/);
    expect(parseInviteLink(invite.inviteLink)).toEqual({ address: 'https://b.example.test', machineId: me, code: invite.code });
    expect(invite.fingerprint.split(' ')).toHaveLength(4);
    expect(Date.parse(invite.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(Date.parse(invite.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
  });

  it('keeps the code sealed on disk', async () => {
    const invite = await b.run(() => createInvite());
    const text = await fs.readFile(path.join(b.dir, 'fleet', 'invites.json'), 'utf8');
    expect(text).not.toContain(invite.code);
  });

  it('refuses links that are not FLUJO invites, and addresses that are not https', async () => {
    expect(await codeOf(Promise.resolve().then(() => parseInviteLink('https://example.com')))).toBe('INVITE_INVALID');
    expect(await codeOf(Promise.resolve().then(() => parseInviteLink('flujo-fleet:1:not-json')))).toBe('INVITE_INVALID');
    expect(await codeOf(b.run(() => createInvite({ address: 'http://example.com' })))).toBe('INVALID_REQUEST');
    const link = inviteLinkFor({ machineId: me, code: 'abcdefghijklmnopqrstuvwxyz' });
    expect(parseInviteLink(` "${link}" `).machineId).toBe(me);
  });

  it('is used once, and stays used after a restart', async () => {
    const invite = await b.run(() => createInvite());
    await expect(b.run(() => acceptInviteProof(proofFor(invite.code), proofFor))).resolves.toMatchObject({ code: invite.code, kind: 'invite' });
    expect(await codeOf(b.run(() => acceptInviteProof(proofFor(invite.code), proofFor)))).toBe('INVITE_USED');
    delete (globalThis as { __flujoFleetStore?: unknown }).__flujoFleetStore;
    expect(await codeOf(b.run(() => acceptInviteProof(proofFor(invite.code), proofFor)))).toBe('INVITE_USED');
  });

  it('expires after 15 minutes', async () => {
    const invite = await b.run(() => createInvite());
    const later = Date.now() + 16 * 60_000;
    expect(await codeOf(b.run(() => acceptInviteProof(proofFor(invite.code), proofFor, later)))).toBe('INVITE_EXPIRED');
  });

  it('refuses a proof made with another code or for another card', async () => {
    const invite = await b.run(() => createInvite());
    expect(await codeOf(b.run(() => acceptInviteProof(proofFor('wrongcode'), proofFor)))).toBe('INVITE_INVALID');
    const otherCard = pairProof(invite.code, '{"card":"someone else"}', me);
    expect(await codeOf(b.run(() => acceptInviteProof(otherCard, proofFor)))).toBe('INVITE_INVALID');
    await expect(b.run(() => acceptInviteProof(proofFor(invite.code), proofFor))).resolves.toMatchObject({ code: invite.code });
  });

  it('keeps at most ten open and closes the oldest instead of refusing', async () => {
    const fresh = await makeMachine('invites-many');
    await fresh.run(getThisMachine);
    const invites: Array<Awaited<ReturnType<typeof createInvite>>> = [];
    for (let index = 0; index < 11; index += 1) invites.push(await fresh.run(() => createInvite()));
    expect(await fresh.run(() => openInviteCount())).toBe(10);
    const error = await fresh.run(() => acceptInviteProof(proofFor(invites[0].code), proofFor)).catch((caught: unknown) => caught);
    expect((error as FleetError).problem.code).toBe('INVITE_EXPIRED');
    expect((error as FleetError).problem.detail).toContain('ten');
    await expect(fresh.run(() => acceptInviteProof(proofFor(invites[10].code), proofFor))).resolves.toMatchObject({ kind: 'invite' });
  });

  it('carries the scopes the invite was made with', async () => {
    const invite = await b.run(() => createInvite({ scopes: ['read', 'models'] }));
    await expect(b.run(() => acceptInviteProof(proofFor(invite.code), proofFor))).resolves.toMatchObject({ scopes: ['read', 'models'] });
    expect(await codeOf(b.run(() => createInvite({ scopes: ['everything' as never] })))).toBe('INVALID_REQUEST');
  });
});

describe('the join invite a created machine starts with', () => {
  it('opens once for 30 minutes from the first boot that saw it and is used once', async () => {
    const joining = await makeMachine('join');
    const machineId = (await joining.run(getThisMachine)).card.machineId;
    const code = 'joincodejoincodejoincode22';
    const env = { FLUJO_FLEET_JOIN: inviteLinkFor({ machineId, code }) };
    const boot = Date.now();
    expect(await joining.run(() => registerJoinInvite(env, boot))).toBe('registered');
    expect(await joining.run(() => registerJoinInvite(env, boot + 60_000))).toBe('known');
    const expected = (candidate: string) => pairProof(candidate, CALLER_CARD, machineId);
    await expect(joining.run(() => acceptInviteProof(expected(code), expected, boot + 29 * 60_000))).resolves.toMatchObject({ kind: 'join' });
    expect(await codeOf(joining.run(() => acceptInviteProof(expected(code), expected, boot + 29 * 60_000)))).toBe('INVITE_USED');
    expect(await joining.run(() => registerJoinInvite(env, boot + 120_000))).toBe('known');
  });

  it('expires 30 minutes after boot', async () => {
    const joining = await makeMachine('join-late');
    const machineId = (await joining.run(getThisMachine)).card.machineId;
    const code = 'latecodelatecodelatecode22';
    const boot = Date.now();
    await joining.run(() => registerJoinInvite({ FLUJO_FLEET_JOIN: inviteLinkFor({ machineId, code }) }, boot));
    const expected = (candidate: string) => pairProof(candidate, CALLER_CARD, machineId);
    expect(await codeOf(joining.run(() => acceptInviteProof(expected(code), expected, boot + 31 * 60_000)))).toBe('INVITE_EXPIRED');
  });

  it('does nothing without FLUJO_FLEET_JOIN or with something else in it', async () => {
    expect(await b.run(() => registerJoinInvite({}))).toBe('none');
    expect(await b.run(() => registerJoinInvite({ FLUJO_FLEET_JOIN: 'hello' }))).toBe('none');
    expect(await b.run(() => registerJoinInvite({ FLUJO_FLEET_JOIN: 'JOINCODEJOINCODEJOINCODE22' }))).toBe('none');
  });

  it('takes the bare code Fleet gives a machine it makes, until FLUJO_FLEET_JOIN_EXPIRES_AT', async () => {
    const joining = await makeMachine('join-bare');
    const machineId = (await joining.run(getThisMachine)).card.machineId;
    const code = newInviteCode();
    expect(code).toMatch(/^[a-z2-7]{26}$/);
    const boot = Date.now();
    const env = { FLUJO_FLEET_JOIN: code, FLUJO_FLEET_JOIN_EXPIRES_AT: new Date(boot + 12 * 60_000).toISOString() };
    expect(await joining.run(() => registerJoinInvite(env, boot))).toBe('registered');
    const expected = (candidate: string) => pairProof(candidate, CALLER_CARD, machineId);
    expect(await codeOf(joining.run(() => acceptInviteProof(expected(code), expected, boot + 13 * 60_000)))).toBe('INVITE_EXPIRED');

    const second = await makeMachine('join-bare-ok');
    const secondId = (await second.run(getThisMachine)).card.machineId;
    const fresh = newInviteCode();
    const later = Date.now();
    await second.run(() => registerJoinInvite({ FLUJO_FLEET_JOIN: fresh, FLUJO_FLEET_JOIN_EXPIRES_AT: new Date(later + 12 * 60_000).toISOString() }, later));
    const proof = (candidate: string) => pairProof(candidate, CALLER_CARD, secondId);
    await expect(second.run(() => acceptInviteProof(proof(fresh), proof, later + 11 * 60_000))).resolves.toMatchObject({ kind: 'join' });
  });

  it('never keeps a join code longer than 30 minutes, and does not open one that already expired', async () => {
    const joining = await makeMachine('join-capped');
    const machineId = (await joining.run(getThisMachine)).card.machineId;
    const code = newInviteCode();
    const boot = Date.now();
    await joining.run(() => registerJoinInvite({ FLUJO_FLEET_JOIN: code, FLUJO_FLEET_JOIN_EXPIRES_AT: new Date(boot + 5 * 60 * 60_000).toISOString() }, boot));
    const expected = (candidate: string) => pairProof(candidate, CALLER_CARD, machineId);
    expect(await codeOf(joining.run(() => acceptInviteProof(expected(code), expected, boot + 31 * 60_000)))).toBe('INVITE_EXPIRED');
    const stale = { FLUJO_FLEET_JOIN: newInviteCode(), FLUJO_FLEET_JOIN_EXPIRES_AT: new Date(boot - 60_000).toISOString() };
    expect(await joining.run(() => registerJoinInvite(stale, boot))).toBe('expired');
  });

  it('writes and reads invite links with the one shared reader the page uses', () => {
    const payload = { address: 'https://pod-4200.proxy.runpod.net', machineId: 'm_abcdefghijklmnopqrstuvwxyz', code: newInviteCode() };
    const link = inviteLinkFor(payload);
    expect(link).toBe(buildFleetInviteLink(payload));
    expect(parseFleetInviteLink(`Here it is: "${link.slice(0, 30)}\n${link.slice(30)}" thanks`)).toEqual(payload);
    expect(parseInviteLink(link)).toEqual(payload);
  });
});

describe('fingerprint words', () => {
  it('has 256 different words', () => {
    expect(FINGERPRINT_WORDS).toHaveLength(256);
    expect(new Set(FINGERPRINT_WORDS).size).toBe(256);
  });

  it('is the same on both machines and differs from either key alone', async () => {
    const one = (await b.run(getThisMachine)).card.publicKey;
    const other = await makeMachine('fingerprint');
    const two = (await other.run(getThisMachine)).card.publicKey;
    expect(fingerprint(one, two)).toBe(fingerprint(two, one));
    expect(fingerprint(one, two)).not.toBe(fingerprint(one));
    expect(fingerprint(one).split(' ').every(word => FINGERPRINT_WORDS.includes(word))).toBe(true);
  });
});
