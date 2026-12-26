jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));

import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import * as needsYou from '@/app/api/needs-you/route';
import * as automations from '@/app/api/planned-executions/route';
import * as backups from '@/app/api/backups/route';
import * as meetings from '@/app/v1/meetings/route';
import * as systemKey from '@/app/api/encryption/system-key/route';
import * as screen from '@/app/api/agent-permissions/route';
import { calledFromAnotherComputer, calledFromOutside } from '@/backend/services/accounts/outsideCaller';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { hashPassword } from '@/backend/services/accounts/passwords';
import { assertLocalRequest, assertOwnerWriteRequest } from '@/utils/http/localRequest';
import type { AccountUser } from '@/shared/types/accounts';
import { TEST_LOG_N, useTemporaryDataDir } from './helpers';

const HERE = 'localhost:4200';
const AWAY = '192.168.1.20:4200';
const now = Date.now();
const FORBIDDEN = { error: 'Forbidden: this endpoint only accepts local requests.' };

let restore: () => Promise<void>;
let cookies: Record<'admin' | 'ben', string>;
const mode = process.env.FLUJO_EXPOSURE_MODE;

beforeAll(async () => {
  const place = await useTemporaryDataDir();
  restore = place.restore;
  for (const name of ['default-workspace', 'ben-ws']) await fs.mkdir(path.join(place.dir, 'workspaces', name, 'db'), { recursive: true });
  const passwordHash = await hashPassword('a long enough test passphrase', TEST_LOG_N);
  const user = (id: string, name: string, role: 'admin' | 'member'): AccountUser => ({
    id, name, displayName: name, passwordHash, role, hostAccess: false, disabled: false, generation: 1, createdAt: now - 1000,
  });
  const admin = user('u_admin00000000000000', 'admin', 'admin');
  const ben = user('u_ben0000000000000000', 'ben', 'member');
  await mutateAccounts(() => ({
    schemaVersion: 1, enabled: true, revision: 0, users: [admin, ben], teams: [], apiTokens: [],
    workspaces: {
      'default-workspace': { ownerType: 'user', ownerId: admin.id, assignedAt: now },
      'ben-ws': { ownerType: 'user', ownerId: ben.id, assignedAt: now },
    },
  }));
  const cookie = async (person: AccountUser) => `flujo-session=${(await createAccountSession(person)).token}`;
  cookies = { admin: await cookie(admin), ben: await cookie(ben) };
});
beforeEach(() => { process.env.FLUJO_EXPOSURE_MODE = 'network'; });
afterAll(async () => {
  if (mode === undefined) delete process.env.FLUJO_EXPOSURE_MODE; else process.env.FLUJO_EXPOSURE_MODE = mode;
  await restore();
});

const ask = (route: string, { host = AWAY, method = 'GET', headers = {}, body }: {
  host?: string; method?: string; headers?: Record<string, string>; body?: unknown;
} = {}) => new NextRequest(`http://${host}${route}`, {
  method, headers: { host, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const forBen = (route: string) => `${route}${route.includes('?') ? '&' : '?'}workspace=ben-ws`;

/** What the two questions a route can ask say about this request, asked inside a real route. */
async function verdicts(request: Request) {
  const route = withWorkspaceRoute(async (current: Request) => Response.json({
    person: assertLocalRequest(current, { strictLoopback: true }) === null,
    ownersPage: assertLocalRequest(current, { strictLoopback: true, ownerGate: true }) === null,
    ownersChange: assertOwnerWriteRequest(current) === null,
    computer: assertLocalRequest(current, { strictLoopback: true, thisComputerOnly: true }) === null,
    outside: calledFromOutside(),
    away: calledFromAnotherComputer(),
  }));
  return (await route(request)).json();
}

describe('a signed-in person away from the computer FLUJO runs on', () => {
  it('counts like at the computer, except for what belongs to the computer itself', async () => {
    const page = { cookie: cookies.ben, 'content-type': 'application/json', 'x-flujo-owner-action': '1', 'sec-fetch-site': 'same-origin' };
    const same = { person: true, ownersPage: true, ownersChange: true, outside: false };
    expect(await verdicts(ask(forBen('/api/flow'), { headers: page }))).toEqual({ ...same, computer: false, away: true });
    process.env.FLUJO_EXPOSURE_MODE = 'localhost';
    expect(await verdicts(ask(forBen('/api/flow'), { host: HERE, headers: page }))).toEqual({ ...same, computer: true, away: false });
    expect(await verdicts(ask(forBen('/api/flow'), { host: HERE, headers: { ...page, 'x-forwarded-for': '203.0.113.7' } })))
      .toEqual({ ...same, computer: false, away: true });
  });

  it('is not somebody another website sends', async () => {
    const page = { cookie: cookies.ben, 'content-type': 'application/json', 'x-flujo-owner-action': '1' };
    expect(await verdicts(ask(forBen('/api/flow'), { headers: { ...page, origin: 'http://192.168.1.99' } })))
      .toMatchObject({ person: false, ownersPage: false, ownersChange: false });
    expect(await verdicts(ask(forBen('/api/flow'), { headers: { ...page, 'sec-fetch-site': 'cross-site' } })))
      .toMatchObject({ ownersChange: false });
  });

  it('reaches meetings, automations, open matters and backups of agents with memory', async () => {
    const headers = { cookie: cookies.ben, 'content-type': 'application/json' };
    const meeting = await meetings.POST(ask(forBen('/v1/meetings'), { method: 'POST', headers, body: { participants: [{ personaId: 'mia' }] } }));
    expect([meeting.status, await meeting.json()]).not.toEqual([403, FORBIDDEN]);
    const automation = await automations.POST(ask(forBen('/api/planned-executions'), { method: 'POST', headers, body: {
      name: 'Morning', trigger: { type: 'schedule', scheduleSpec: { kind: 'daily', time: '08:00' } }, personaId: 'mia', prompt: 'Hello',
    } }));
    expect([automation.status, await automation.json()]).not.toEqual([403, FORBIDDEN]);
    expect((await needsYou.GET(ask(forBen('/api/needs-you'), { headers }))).status).toBe(200);
    expect((await backups.GET(ask(forBen('/api/backups'), { headers }))).status).toBe(200);
  });

  it('gets nothing of another workspace, and nobody gets anything without a sign-in', async () => {
    for (const route of ['/v1/meetings', '/api/planned-executions', '/api/needs-you']) {
      expect((await proxy(ask(route, { headers: { cookie: cookies.ben } }))).status).toBe(404);
      expect((await proxy(ask(forBen(route)))).status).toBe(401);
    }
    expect((await meetings.GET(ask('/v1/meetings', { headers: { cookie: cookies.ben } }))).status).toBe(404);
    expect((await meetings.GET(ask(forBen('/v1/meetings')))).status).toBe(401);
  });

  it('never gets the key that opens every workspace or the screen, not even as an admin', async () => {
    const headers = { cookie: cookies.admin, 'content-type': 'application/json' };
    const key = await systemKey.POST(ask('/api/encryption/system-key', { method: 'POST', headers, body: { action: 'reveal' } }));
    expect([key.status, (await key.json()).code]).toEqual([403, 'THIS_COMPUTER_ONLY']);
    const allowed = await screen.PUT(ask('/api/agent-permissions', {
      method: 'PUT', headers, body: { capability: 'screen', everyone: true, agents: [] },
    }));
    expect([allowed.status, (await allowed.json()).code]).toEqual([403, 'THIS_COMPUTER_ONLY']);
  });
});
