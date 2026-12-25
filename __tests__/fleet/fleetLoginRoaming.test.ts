/**
 * Codex login roaming (#1887): one machine is the home of a ChatGPT Codex login, the others hold copies. A copy's
 * refresh goes to the home, the home keeps only a newer login and sends it on, and a refresh token that a newer
 * login replaced is never handed out again — so no two machines ever refresh with the same token.
 *
 * Each machine is its own module instance with its own login and state; the "network" calls the other machine's
 * `receiveLoginPush` the way `POST /api/fleet/logins/codex` would.
 */

import type { FleetLoginPushResult, FleetScope } from '@/shared/types/fleet';
import { FleetError } from '@/backend/services/fleet/errors';

type Roaming = typeof import('@/backend/services/fleet/loginRoaming');

interface Machine {
  id: string;
  roaming: Roaming;
  login?: Buffer;
  state: Map<string, unknown>;
  online: boolean;
  scopes: FleetScope[];
  linkHomes: string[];
  unlinked: Set<string>;
  linksUnreadable: boolean;
}

const machines = new Map<string, Machine>();

function auth(refreshToken: string, minute: number): Buffer {
  return Buffer.from(JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: { access_token: `access-${refreshToken}`, refresh_token: refreshToken, id_token: 'id' },
    last_refresh: new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString(),
  }));
}

const tokenOf = (machine: Machine) => machine.login ? (JSON.parse(machine.login.toString()) as { tokens: { refresh_token: string } }).tokens.refresh_token : undefined;

async function network(from: string, to: string, path: string, body: string): Promise<FleetLoginPushResult> {
  const target = machines.get(to)!;
  if (!target.online) throw FleetError.of('PEER_UNREACHABLE', `${to} is not reachable.`);
  expect(path).toBe('/api/fleet/logins/codex');
  return target.roaming.receiveLoginPush({ peerId: from, scopes: machines.get(from)!.scopes }, JSON.parse(body));
}

function boot(id: string): Machine {
  const machine: Machine = {
    id, roaming: undefined as unknown as Roaming, state: new Map(), online: true, scopes: ['read', 'manage', 'logins'], linkHomes: [], unlinked: new Set(), linksUnreadable: false,
  };
  machines.set(id, machine);
  jest.isolateModules(() => {
    jest.doMock('@/backend/services/fleet/codexLogin', () => {
      const actual = jest.requireActual('@/backend/services/fleet/codexLogin') as typeof import('@/backend/services/fleet/codexLogin');
      return {
        ...actual,
        readCodexLogin: async () => machine.login ? actual.describeCodexLogin(machine.login) : null,
        writeCodexLogin: async (bytes: Buffer) => { actual.describeCodexLogin(bytes); machine.login = bytes; },
      };
    });
    jest.doMock('@/backend/services/fleet/store', () => ({
      ...jest.requireActual<object>('@/backend/services/fleet/store'),
      readFleetState: async (name: string, fallback: unknown) => structuredClone(machine.state.get(name) ?? fallback),
      updateFleetState: async (name: string, fallback: unknown, change: (state: unknown) => { value: unknown; result: unknown }) => {
        const { value, result } = change(structuredClone(machine.state.get(name) ?? fallback));
        machine.state.set(name, structuredClone(value));
        return result;
      },
    }));
    jest.doMock('@/backend/services/fleet/client', () => ({
      fleetJson: async (to: string, path: string, init: { body: string }) => network(id, to, path, init.body),
      fleetFetch: jest.fn(),
    }));
    jest.doMock('@/backend/services/fleet/links', () => ({
      getLink: async (other: string) => {
        if (machine.linksUnreadable) throw new Error('links.json could not be read');
        return machine.unlinked.has(other) ? null : { machineId: other, card: { name: other } };
      },
      updateLink: async (_other: string, change: (link: { loginHomes?: string[] }) => { loginHomes?: string[] }) => {
        machine.linkHomes = change({ loginHomes: machine.linkHomes }).loginHomes ?? [];
      },
    }));
    jest.doMock('@/backend/services/fleet/events', () => ({ recordFleetEvent: jest.fn() }));
    machine.roaming = require('@/backend/services/fleet/loginRoaming') as Roaming;
  });
  return machine;
}

/** The home copies its login to each copy, as `copyToMachine` + `POST /api/fleet/receive` do. */
async function share(home: Machine, ...copies: Machine[]): Promise<void> {
  const { describeCodexLogin, envelopeOf } = jest.requireActual('@/backend/services/fleet/codexLogin') as typeof import('@/backend/services/fleet/codexLogin');
  for (const copy of copies) {
    const login = describeCodexLogin(home.login!);
    await copy.roaming.receiveCopiedLogin(home.id, envelopeOf(login));
    await home.roaming.noteLoginCopied(copy.id, login);
  }
}

let home: Machine;
let laptop: Machine;
let cloud: Machine;

beforeEach(() => {
  machines.clear();
  home = boot('home');
  laptop = boot('laptop');
  cloud = boot('cloud');
  home.login = auth('r1', 0);
});

afterEach(() => {
  for (const machine of machines.values()) machine.roaming.stopLoginRoaming();
});

describe('Codex login roaming', () => {
  it('copies record their home, and the home its copies', async () => {
    await share(home, laptop, cloud);
    expect(tokenOf(laptop)).toBe('r1');
    expect(await laptop.roaming.readRoamingState()).toMatchObject({ home: 'home' });
    expect(laptop.linkHomes).toEqual(['codex']);
    expect(await home.roaming.readRoamingState()).toMatchObject({ copies: ['laptop', 'cloud'] });
  });

  it('a copy\'s refresh goes to the home, which sends it on to every other copy', async () => {
    await share(home, laptop, cloud);
    laptop.login = auth('r2', 5);
    await laptop.roaming.roamOnce();
    await home.roaming.roamOnce();
    expect([tokenOf(home), tokenOf(laptop), tokenOf(cloud)]).toEqual(['r2', 'r2', 'r2']);
    expect((await home.roaming.readRoamingState())?.pending).toEqual([]);
  });

  it('the home\'s own refresh reaches every copy', async () => {
    await share(home, laptop, cloud);
    home.login = auth('r2', 3);
    await home.roaming.roamOnce();
    expect([tokenOf(laptop), tokenOf(cloud)]).toEqual(['r2', 'r2']);
  });

  it('a machine that is away catches up when it is back, without a timer of its own', async () => {
    await share(home, laptop, cloud);
    cloud.online = false;
    home.login = auth('r2', 3);
    await home.roaming.roamOnce();
    expect(tokenOf(cloud)).toBe('r1');
    expect((await home.roaming.readRoamingState())?.pending).toEqual(['cloud']);
    await cloud.roaming.roamOnce();
    expect(tokenOf(cloud)).toBe('r1');
    cloud.online = true;
    await home.roaming.roamOnce();
    expect(tokenOf(cloud)).toBe('r2');
    expect((await home.roaming.readRoamingState())?.pending).toEqual([]);
  });

  it('the home keeps only a newer login and answers an older one with its own', async () => {
    await share(home, laptop);
    home.login = auth('r2', 10);
    laptop.online = false;
    await home.roaming.roamOnce();
    laptop.online = true;
    laptop.login = auth('r1b', 4);
    await laptop.roaming.roamOnce();
    expect(tokenOf(home)).toBe('r2');
    expect(tokenOf(laptop)).toBe('r2');
  });

  it('never hands out a refresh token that a newer login replaced', async () => {
    await share(home, laptop, cloud);
    laptop.login = auth('r2', 5);
    await laptop.roaming.roamOnce();
    await home.roaming.roamOnce();
    expect(tokenOf(cloud)).toBe('r2');
    // An old backup puts the replaced login back on the cloud machine, even with a later time.
    cloud.login = auth('r1', 9);
    await cloud.roaming.roamOnce();
    expect(tokenOf(home)).toBe('r2');
    // And the home answers anyone offering the replaced login with the current one.
    const answer = await home.roaming.receiveLoginPush({ peerId: 'cloud', scopes: ['logins'] },
      { login: 'codex', auth: auth('r1', 9).toString('base64') });
    expect(answer.kept).toBe('mine');
    expect(JSON.parse(Buffer.from(answer.login!.auth, 'base64').toString()).tokens.refresh_token).toBe('r2');
  });

  it('two copies that refreshed at the same time end with one login everywhere', async () => {
    await share(home, laptop, cloud);
    laptop.login = auth('rL', 5);
    cloud.login = auth('rC', 6);
    await laptop.roaming.roamOnce();
    await cloud.roaming.roamOnce();
    await home.roaming.roamOnce();
    await laptop.roaming.roamOnce();
    expect(new Set([tokenOf(home), tokenOf(laptop), tokenOf(cloud)])).toEqual(new Set(['rC']));
  });

  it('refuses logins from machines without "logins" or that do not share this login', async () => {
    await share(home, laptop);
    const envelope = { login: 'codex', auth: auth('rX', 30).toString('base64') };
    await expect(home.roaming.receiveLoginPush(null, envelope)).rejects.toMatchObject({ problem: expect.objectContaining({ code: 'SCOPE_DENIED' }) });
    await expect(home.roaming.receiveLoginPush({ peerId: 'laptop', scopes: ['read'] }, envelope))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'SCOPE_DENIED' }) });
    await expect(home.roaming.receiveLoginPush({ peerId: 'stranger', scopes: ['logins'] }, envelope))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'LOGIN_NOT_COPYABLE' }) });
    expect(tokenOf(home)).toBe('r1');
  });

  it('a home that sends its login to others does not take a copy from elsewhere', async () => {
    await share(home, laptop);
    const { describeCodexLogin, envelopeOf } = jest.requireActual('@/backend/services/fleet/codexLogin') as typeof import('@/backend/services/fleet/codexLogin');
    await expect(home.roaming.receiveCopiedLogin('cloud', envelopeOf(describeCodexLogin(auth('z', 50)))))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'LOGIN_NOT_COPYABLE' }) });
  });

  it('a copy that passed the login on is its home afterwards, even when its links cannot be read then', async () => {
    await share(home, laptop);
    laptop.unlinked.add('home');
    laptop.linksUnreadable = true;
    await share(laptop, cloud);
    const state = await laptop.roaming.readRoamingState();
    expect(state?.home).toBeUndefined();
    expect(state?.copies).toEqual(['cloud']);
    laptop.linksUnreadable = false;
    cloud.login = auth('r2', 5);
    await cloud.roaming.roamOnce();
    expect(tokenOf(laptop)).toBe('r2');
  });

  it('a copy becomes the login\'s home once its home is unlinked', async () => {
    await share(home, laptop);
    laptop.unlinked.add('home');
    const { describeCodexLogin } = jest.requireActual('@/backend/services/fleet/codexLogin') as typeof import('@/backend/services/fleet/codexLogin');
    await laptop.roaming.noteLoginCopied('cloud', describeCodexLogin(laptop.login!));
    const state = await laptop.roaming.readRoamingState();
    expect(state?.home).toBeUndefined();
    expect(state?.copies).toEqual(['cloud']);
  });

  it('does nothing while no login is shared', async () => {
    laptop.online = false;
    laptop.login = auth('own', 1);
    await home.roaming.roamOnce();
    await laptop.roaming.roamOnce();
    expect(await laptop.roaming.readRoamingState()).toBeUndefined();
    expect(tokenOf(laptop)).toBe('own');
  });

  it('starts one watcher only', () => {
    const setInterval = jest.spyOn(global, 'setInterval');
    home.roaming.startLoginRoaming();
    home.roaming.startLoginRoaming();
    expect(setInterval).toHaveBeenCalledTimes(1);
    expect(setInterval).toHaveBeenCalledWith(expect.any(Function), home.roaming.LOGIN_ROAMING_INTERVAL_MS);
    setInterval.mockRestore();
  });
});
