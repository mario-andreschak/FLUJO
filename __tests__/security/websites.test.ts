/** Which websites may use FLUJO: every address for programs, asked by a program, by pages and by other websites. */
jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));

import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';
import { DELETE, GET, POST } from '@/app/api/websites/route';
import { hashPassword } from '@/backend/services/accounts/passwords';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { issueAccountToken } from '@/backend/services/accounts/tokens';
import { issueOwnerCredential } from '@/backend/services/security/ownerCredentials';
import { readWebsites } from '@/backend/services/websites';
import type { AccountUser } from '@/shared/types/accounts';
import type { WebsitesAnswer } from '@/shared/types/websites';
import { PUBLIC_OPENAI_EXACT_PATHS, PUBLIC_WELL_KNOWN_EXACT_PATHS } from '@/utils/http/publicApiAllowlist';
import { TEST_LOG_N, useTemporaryDataDir } from '../accounts/helpers';
import { refusalIn } from '../helpers/refusals';

const DOORS = [...PUBLIC_OPENAI_EXACT_PATHS, ...PUBLIC_WELL_KNOWN_EXACT_PATHS];
const SITE = 'https://shop.example';
const ONLY: Readonly<Record<string, string>> = { '/v1/messages': 'POST', '/v1/messages/count_tokens': 'POST', '/v1/models': 'GET', '/v1/responses': 'POST' };
const methodsOf = (door: string) => door in ONLY ? [ONLY[door]] : ['GET', 'POST'];
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
type Headers = Record<string, string>;
/** What a browser sends for a picture and for a link in a chat, with and without its own words about it. */
const OPENED_IN_A_TEXT: Headers[] = [
  { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'image' },
  { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'document' },
  { referer: 'http://localhost:4200/chat', accept: 'image/avif,image/webp,*/*;q=0.8' },
  { referer: 'http://localhost:4200/chat', accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
];

const ask = (address: string, headers: Headers = {}, method = 'GET') =>
  proxy(new NextRequest(`http://localhost:4200${address}`, { method, headers: { host: 'localhost:4200', ...headers } }));
const isLetIn = (response: Response) => response.headers.get('x-middleware-next') === '1';
const readableBy = (response: Response) => response.headers.get('access-control-allow-origin');

const settings = (method: string, website?: string) => {
  const inAddress = website !== undefined && method === 'DELETE' ? `?${new URLSearchParams({ website })}` : '';
  return new NextRequest(`http://localhost:4200/api/websites${inAddress}`, {
    method, headers: { host: 'localhost:4200' }, ...(method === 'POST' && { body: JSON.stringify({ website }) }),
  });
};
const list = async (): Promise<WebsitesAnswer> => (await GET(settings('GET'))).json();
const allow = (website: string) => POST(settings('POST', website));
const takeBack = (website: string) => DELETE(settings('DELETE', website));

let dir: string;
let restore: () => Promise<void>;
const environment = { ...process.env };

beforeEach(async () => {
  ({ dir, restore } = await useTemporaryDataDir());
  await fs.mkdir(path.join(dir, 'workspaces', 'default-workspace'), { recursive: true });
});
afterEach(async () => {
  for (const name of ['FLUJO_OWNER_AUTH_FILE', 'FLUJO_EXPOSURE_MODE', 'FLUJO_WORKER_MODE', 'FLUJO_SNAPSHOT_CONTROL_TOKEN']) {
    if (environment[name] === undefined) delete process.env[name];
    else process.env[name] = environment[name];
  }
  (globalThis as { __flujoTurnedAwayWebsites?: Map<string, number> }).__flujoTurnedAwayWebsites?.clear();
  await restore();
});

describe.each(DOORS)('%s', (door) => {
  it.each<[string, Headers]>([
    ['a program', {}],
    ['a program that names itself with a key of its own', { authorization: 'Bearer anything' }],
    ['FLUJO’s own page', { origin: 'http://localhost:4200', 'sec-fetch-site': 'same-origin' }],
    ['FLUJO’s own page, which names no address when it only reads', { 'sec-fetch-site': 'same-origin' }],
    ['a person who types the address', { 'sec-fetch-site': 'none' }],
    ['a page of this computer', { origin: 'http://localhost:5173', 'sec-fetch-site': 'same-site' }],
    ['a page of this computer under its number', { origin: 'http://127.0.0.1:8080', 'sec-fetch-site': 'cross-site' }],
    ['a page of this computer under its other number', { origin: 'http://[::1]:3000', 'sec-fetch-site': 'cross-site' }],
  ])('lets in %s', async (_who, headers) => {
    for (const method of methodsOf(door)) {
      const response = await ask(door, headers, method);
      expect(isLetIn(response)).toBe(true);
      expect(readableBy(response)).toBe(headers.origin ?? null);
    }
    expect((await list()).turnedAway).toEqual([]);
  });

  it.each<[string, Headers, string]>([
    ['a request', { origin: SITE, 'sec-fetch-site': 'cross-site' }, 'POST'],
    ['a request as plain text', { origin: SITE, 'content-type': 'text/plain' }, 'POST'],
    ['a request with a key nobody uses here', { origin: SITE, authorization: 'Bearer anything' }, 'POST'],
    ['a picture or a link', { referer: `${SITE}/basket?id=1`, 'sec-fetch-site': 'cross-site' }, 'GET'],
    ['the question before a request', { origin: SITE, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' }, 'OPTIONS'],
  ])('turns another website away until the person allows it: %s', async (_what, headers, method) => {
    const refused = await ask(door, headers, method);
    expect(refused.status).toBe(403);
    expect(isLetIn(refused)).toBe(false);
    expect(readableBy(refused)).toBeNull();
    expect((await list()).turnedAway).toEqual([{ website: SITE, at: expect.any(Number) }]);

    expect(await (await allow(SITE)).json()).toMatchObject({ allowed: [SITE], turnedAway: [] });
    const answered = await ask(door, headers, method);
    if (method === 'OPTIONS') {
      expect(answered.status).toBe(204);
      expect(answered.headers.get('access-control-allow-headers')).toBe('authorization, content-type');
      expect(answered.headers.get('access-control-allow-methods')).toBe('POST');
    } else if (methodsOf(door).includes(method)) expect(isLetIn(answered)).toBe(true);
    else expect(answered.status).toBe(405);
    expect(readableBy(answered)).toBe(headers.origin ?? null);
    expect(answered.headers.get('vary')).toBe('Origin');
    expect((await ask(door, { ...headers, origin: 'https://other.example' }, method)).status).toBe(403);

    await takeBack(SITE);
    expect((await ask(door, headers, method)).status).toBe(403);
  });

  it('turns away a page whose address only leads to this computer', async () => {
    for (const headers of [{}, { origin: 'http://rebound.example:4200', 'sec-fetch-site': 'same-origin' }] as Headers[]) {
      for (const method of ['GET', 'POST', 'OPTIONS']) {
        expect((await ask(door, { host: 'rebound.example:4200', ...headers }, method)).status).toBe(403);
      }
    }
  });

  it('turns away an app view and a page without an address', async () => {
    for (const origin of ['http://app0123.localhost:4201', 'null']) {
      expect((await ask(door, { origin }, 'POST')).status).toBe(403);
    }
  });

  it('lets a website in that brings a key where keys are used', async () => {
    const { token, record } = issueOwnerCredential(['openai:read', 'openai:execute'], Date.now() + 60_000);
    process.env.FLUJO_OWNER_AUTH_FILE = path.join(dir, 'owner.json');
    await fs.writeFile(process.env.FLUJO_OWNER_AUTH_FILE, JSON.stringify({ schemaVersion: 1, ownerId: 'owner', credentials: [record] }), { mode: 0o600 });
    const method = ['/v1/models', '/v1/a2a/card', '/.well-known/agent-card.json'].includes(door) ? 'GET' : 'POST';
    const withKey = await ask(door, { origin: SITE, authorization: `Bearer ${token}` }, method);
    expect(isLetIn(withKey)).toBe(true);
    expect(readableBy(withKey)).toBe(SITE);
    for (const key of [{}, { authorization: 'Bearer anything' }] as Headers[]) {
      const without = await ask(door, { origin: SITE, ...key }, method);
      expect(without.status).toBe(401);
      expect(readableBy(without)).toBeNull();
    }
    const question = { origin: SITE, 'access-control-request-method': method };
    expect((await ask(door, { ...question, 'access-control-request-headers': 'authorization' }, 'OPTIONS')).status).toBe(204);
    expect((await ask(door, { ...question, 'access-control-request-headers': 'content-type' }, 'OPTIONS')).status).toBe(403);
    expect((await readWebsites()).needsKey).toBe(true);
  });
});

it('lets a website with a key use a worker, and none without', async () => {
  process.env.FLUJO_WORKER_MODE = '1';
  process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN = 'w'.repeat(40);
  const withKey = await ask('/v1/models', { origin: SITE, authorization: `Bearer ${'w'.repeat(40)}` });
  expect(isLetIn(withKey)).toBe(true);
  expect(readableBy(withKey)).toBe(SITE);
  const without = await ask('/v1/models', { origin: SITE });
  expect(isLetIn(without)).toBe(false);
  expect(readableBy(without)).toBeNull();
});

it('lets a website in with the key of a person, not because the person is signed in or allowed it before', async () => {
  await allow(SITE);
  const now = Date.now();
  const anna: AccountUser = {
    id: 'u_anna000000000000000', name: 'anna', displayName: 'Anna', passwordHash: await hashPassword('a long enough test passphrase', TEST_LOG_N),
    role: 'admin', hostAccess: true, disabled: false, generation: 1, createdAt: now - 1000,
  };
  const key = issueAccountToken({ userId: anna.id, scopes: ['openai:read', 'openai:execute'] });
  await mutateAccounts(() => ({
    schemaVersion: 1, enabled: true, revision: 0, users: [anna], teams: [],
    workspaces: { 'default-workspace': { ownerType: 'user', ownerId: anna.id, assignedAt: now } },
    apiTokens: [key.record],
  }));
  process.env.FLUJO_EXPOSURE_MODE = 'network';
  const home: Headers = { host: '192.168.1.20:4200' };
  const signedIn: Headers = { ...home, 'user-agent': BROWSER, cookie: `flujo-session=${(await createAccountSession(anna)).token}` };

  expect(isLetIn(await ask('/v1/models', { ...home, origin: SITE, authorization: `Bearer ${key.token}` }))).toBe(true);
  expect(isLetIn(await ask('/v1/models', { ...home, authorization: `Bearer ${key.token}` }))).toBe(true);
  expect(isLetIn(await ask('/v1/models', { ...signedIn, referer: 'http://192.168.1.20:4200/chat' }))).toBe(true);
  expect(isLetIn(await ask('/v1/chat/completions', { ...signedIn, origin: 'http://192.168.1.20:4200' }, 'POST'))).toBe(true);
  expect(isLetIn(await ask('/v1/chat/completions', signedIn, 'POST'))).toBe(true);
  expect(isLetIn(await ask('/v1/models', signedIn))).toBe(true);
  const refused = await ask('/v1/chat/completions', { ...signedIn, origin: SITE }, 'POST');
  expect(refused.status).toBe(403);
  expect((await refusalIn(refused)).error).toMatch(/needs a key/);
  for (const page of [{ origin: SITE }, { referer: `${SITE}/` }, {}] as Headers[]) {
    expect((await ask('/v1/chat/completions', { ...signedIn, ...page })).status).toBe(403);
  }
  const question = { ...home, origin: SITE, 'access-control-request-method': 'POST' };
  expect((await ask('/v1/chat/completions', { ...question, 'access-control-request-headers': 'content-type' }, 'OPTIONS')).status).toBe(403);
  expect((await ask('/v1/chat/completions', { ...question, 'access-control-request-headers': 'authorization' }, 'OPTIONS')).status).toBe(204);
});

it('lets no other website start a chat with an address alone, also when an older browser does not name it', async () => {
  const chat = '/v1/chat/completions?model=a&message=b';
  for (const method of ['GET', 'HEAD']) {
    expect(isLetIn(await ask(chat, {}, method))).toBe(method === 'GET');
    expect(isLetIn(await ask(chat, { 'user-agent': BROWSER, referer: 'http://localhost:4200/chat' }, method))).toBe(method === 'GET');
    for (const page of [{}, { referer: `${SITE}/` }] as Headers[]) {
      expect((await ask(chat, { 'user-agent': BROWSER, ...page }, method)).status).toBe(403);
    }
  }
  const fromMail = await ask(chat, { 'user-agent': BROWSER, 'sec-fetch-site': 'none' });
  expect(fromMail.status).toBe(403);
  expect((await refusalIn(fromMail)).error).toMatch(/link in a mail/);
  expect((await ask('/v1/chat/completion%73?model=a&message=b', { 'user-agent': BROWSER, 'sec-fetch-site': 'none' })).status).toBe(403);
  expect(isLetIn(await ask(chat, { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; en-US) PowerShell/7.5.0' }))).toBe(true);
  expect(isLetIn(await ask(chat, { 'user-agent': BROWSER, 'sec-fetch-site': 'same-origin' }))).toBe(true);
  for (const opened of OPENED_IN_A_TEXT) {
    const inChat = await ask(chat, { 'user-agent': BROWSER, ...opened });
    expect(inChat.status).toBe(403);
    expect(isLetIn(inChat)).toBe(false);
  }
  expect(isLetIn(await ask(chat, { 'user-agent': BROWSER, 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' }))).toBe(true);
  expect((await list()).turnedAway.map(({ website }) => website)).toEqual([SITE, 'null']);
  await allow(SITE);
  expect(isLetIn(await ask(chat, { 'user-agent': BROWSER, referer: `${SITE}/` }))).toBe(true);
  expect(isLetIn(await ask('/v1/models', { 'user-agent': BROWSER }))).toBe(true);
});

it.each(['/api/browse?path=', '/api/data-folder?look=', '/api/projects?folder='])('looks into a folder that an address names only for its own page and for programs: %s', async (address) => {
  const place = `${address}${encodeURIComponent('\\\\somebody\\share')}`;
  for (const page of [{}, { referer: `${SITE}/` }, { 'sec-fetch-site': 'none' }, ...OPENED_IN_A_TEXT] as Headers[]) {
    expect((await ask(place, { 'user-agent': BROWSER, ...page })).status).toBe(403);
  }
  for (const page of [{ referer: 'http://localhost:4200/' }, { 'sec-fetch-site': 'same-origin' }] as Headers[]) {
    expect(isLetIn(await ask(place, { 'user-agent': BROWSER, ...page }))).toBe(true);
  }
  expect(isLetIn(await ask(place))).toBe(true);
  expect(isLetIn(await ask(address.split('?')[0], { 'user-agent': BROWSER, 'sec-fetch-site': 'none' }))).toBe(true);
});

it('keeps every other address for FLUJO itself, also for an allowed website', async () => {
  await allow(SITE);
  for (const address of ['/api/websites', '/api/storage', '/api/oauth/initiate', '/api/oauth/reset', '/v1/chat/conversations', '/mcp-proxy/bash', '/mcp-flows']) {
    for (const headers of [{ origin: SITE }, { 'sec-fetch-site': 'cross-site' }] as Headers[]) {
      expect((await ask(address, headers, 'POST')).status).toBe(403);
      expect((await ask(address, headers)).status).toBe(403);
    }
    expect(isLetIn(await ask(address, { origin: 'http://localhost:4200' }, 'POST'))).toBe(true);
    expect(isLetIn(await ask(address))).toBe(true);
  }
  expect(isLetIn(await ask('/api/oauth/callback?code=c', { 'sec-fetch-site': 'cross-site' }))).toBe(true);
  expect((await list()).turnedAway).toEqual([]);
});

it('shows the last websites, newest first, each once', async () => {
  for (let time = 0; time < 1000; time += 1) await ask('/v1/models', { origin: SITE });
  expect((await list()).turnedAway).toHaveLength(1);
  for (let site = 0; site < 100; site += 1) await ask('/v1/models', { origin: `https://site${site}.example` });
  await ask('/v1/models', { origin: 'https://site95.example' });
  const { turnedAway } = await list();
  expect(turnedAway.length).toBeLessThan(50);
  expect(turnedAway.slice(0, 3).map(({ website }) => website)).toEqual(['https://site95.example', 'https://site99.example', 'https://site98.example']);
});

it('keeps what is allowed, one website at a time, and only real ones', async () => {
  await Promise.all([allow(SITE), allow('https://b.example:8443'), allow('app://obsidian.md')]);
  await allow(SITE);
  expect((await list()).allowed.toSorted()).toEqual(['app://obsidian.md', 'https://b.example:8443', SITE].toSorted());
  for (const website of ['null', '*', 'https://*', 'shop.example', 'https://shop.example/basket', '']) {
    expect((await allow(website)).status).toBe(400);
  }
  expect((await ask('/v1/models', { origin: 'null' })).status).toBe(403);
});

it.each(['file://', 'app://obsidian.md', 'https://shop.example/'])('can allow what the list shows: %s', async (origin) => {
  expect((await ask('/v1/models', { origin })).status).toBe(403);
  const [{ website }] = (await list()).turnedAway;
  expect(await (await allow(website)).json()).toMatchObject({ allowed: [origin], turnedAway: [] });
  expect(readableBy(await ask('/v1/models', { origin }))).toBe(origin);
});

it('lets no website in while the list is damaged, and allowing one again repairs it', async () => {
  await allow(SITE);
  await fs.writeFile(path.join(dir, 'workspaces', 'default-workspace', 'db', 'websites.json'), '{"broken');
  expect((await ask('/v1/models', { origin: SITE })).status).toBe(403);
  expect(isLetIn(await ask('/v1/models'))).toBe(true);
  expect((await (await allow(SITE)).json()).allowed).toEqual([SITE]);
  expect(isLetIn(await ask('/v1/models', { origin: SITE }))).toBe(true);
});
