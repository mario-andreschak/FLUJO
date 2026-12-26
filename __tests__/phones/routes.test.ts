/** What the page of a phone asks FLUJO for (#2170). */
import fs from 'node:fs/promises';
import path from 'node:path';
import { hashPassword } from '@/backend/services/accounts/passwords';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { mutateAccounts } from '@/backend/services/accounts/store';
import type { AccountUser } from '@/shared/types/accounts';
import { TEST_LOG_N, useTemporaryDataDir } from '../accounts/helpers';
import { newSenderKeys } from '@/backend/services/phones/seal';

jest.mock('@/backend/services/fleet/listener', () => ({
  ...jest.requireActual('@/backend/services/fleet/listener'),
  networkAddresses: (port: number) => [`http://192.168.1.20:${port}`],
}));

import { DELETE } from '@/app/api/phones/[id]/route';
import { POST as tryIt } from '@/app/api/phones/[id]/try/route';
import { POST as here } from '@/app/api/phones/here/route';
import { GET as list, PUT } from '@/app/api/phones/route';
import { wordsFor } from '@/app/phone/wordsForPhones';
import { registerPhone, startPhones } from '@/backend/services/phones';
import { GET as wayIn } from '@/app/api/phones/way-in/route';

const HOST = 'localhost:4200';
const ask = (path: string, method = 'GET', body?: unknown) => new Request(`http://${HOST}${path}`, {
  method, headers: { host: HOST, cookie, origin: `http://${HOST}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const registration = {
  address: { endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/x', keys: { p256dh: newSenderKeys().publicKey, auth: Buffer.alloc(16).toString('base64url') } },
  name: 'Pixel 8', choices: { language: 'de', sound: true, always: false, withoutName: false },
};
let cookie = '';
async function signIn(): Promise<void> {
  const admin: AccountUser = {
    id: 'u_boss000000000000000', name: 'boss', displayName: 'Boss', passwordHash: await hashPassword('a long enough test passphrase', TEST_LOG_N),
    role: 'admin', hostAccess: false, disabled: false, generation: 1, createdAt: 1,
  };
  await mutateAccounts(() => ({ schemaVersion: 1, enabled: true, revision: 0, users: [admin], apiTokens: [], teams: [], workspaces: {} }));
  cookie = `flujo-session=${(await createAccountSession(admin)).token}`;
}
const idOf = (id: string) => ({ params: Promise.resolve({ id }) });

let restore: () => Promise<void>;
beforeEach(async () => {
  let dir: string;
  ({ dir, restore } = await useTemporaryDataDir());
  await fs.mkdir(path.join(dir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
  Object.assign(globalThis, { __flujoFleetStore: undefined, __flujo_workspace_names: undefined });
  process.env.PORT = '4200';
  await startPhones(wordsFor);
});
afterEach(async () => {
  delete process.env.FLUJO_EXPOSURE_MODE;
  delete process.env.PORT;
  cookie = '';
  await restore();
});

it('takes a phone in, lists it without its address, and lets it go again', async () => {
  const { publicKey, phones } = await (await list(ask('/api/phones?key=1'))).json();
  expect(publicKey).toMatch(/^B[\w-]{86}$/);
  expect(phones).toEqual([]);
  const { id } = await (await PUT(ask('/api/phones', 'PUT', registration))).json();
  const listed = await (await list(ask('/api/phones'))).json();
  expect(listed.phones).toEqual([{ id, name: 'Pixel 8', since: expect.any(Number), choices: registration.choices }]);
  expect((await here(ask('/api/phones/here', 'POST', { window: 'w', agoMs: 0, left: true }))).status).toBe(204);
  expect((await DELETE(ask(`/api/phones/${id}`, 'DELETE'), idOf(id) as never)).status).toBe(204);
  expect((await (await list(ask('/api/phones'))).json()).phones).toEqual([]);
  expect(await (await tryIt(ask(`/api/phones/${id}/try`, 'POST'), idOf(id) as never)).json()).toEqual({ state: 'gone' });
});

it.each([
  ['an address in the own network', { address: { ...registration.address, endpoint: 'https://192.168.1.5/x' } }],
  ['an address without https', { address: { ...registration.address, endpoint: 'http://push.example.org/x' } }],
  ['keys no browser made', { address: { ...registration.address, keys: { p256dh: 'x', auth: 'y' } } }],
  ['no name', { name: '' }],
  ['no choices', { choices: {} }],
])('refuses %s', async (_what, change) => {
  expect((await PUT(ask('/api/phones', 'PUT', { ...registration, ...change }))).status).toBe(400);
});

it('names an address only where other devices are let in and have to sign in', async () => {
  const ways = async (page = 'http://localhost:4200') => (await wayIn(ask(`/api/phones/way-in?page=${encodeURIComponent(page)}`))).json();
  const closed = { isOpen: false, addresses: [] };
  const home = { address: 'http://192.168.1.20:4200', isSecure: false };
  expect(await ways('https://flujo.example.com')).toEqual(closed);
  process.env.FLUJO_EXPOSURE_MODE = 'network';
  expect(await ways('https://flujo.example.com')).toMatchObject({ code: 'SIGN_IN_NOT_SET_UP' });
  await signIn();
  expect(await ways()).toEqual({ isOpen: true, addresses: [home] });
  expect(await ways('https://flujo.example.com')).toEqual({ isOpen: true, addresses: [{ address: 'https://flujo.example.com', isSecure: true }, home] });
  expect(await ways('http://192.168.1.20:4200')).toEqual({ isOpen: true, addresses: [home] });
  expect(await ways('http://flujo.example.com')).toEqual({ isOpen: true, addresses: [home] });
});

it('offers the secure address of a page or of a phone, also when FLUJO itself answers only this computer', async () => {
  process.env.FLUJO_EXPOSURE_MODE = 'network';
  await signIn();
  const secure = { address: 'https://flujo.example.com', isSecure: true };
  const ways = async (page: string) => (await wayIn(ask(`/api/phones/way-in?page=${encodeURIComponent(page)}`))).json();
  delete process.env.FLUJO_EXPOSURE_MODE;
  expect(await ways('http://localhost:4200')).toEqual({ isOpen: false, addresses: [] });
  expect(await ways(secure.address)).toEqual({ isOpen: true, addresses: [secure] });
  const account = { kind: 'session' as const, userId: 'u_boss000000000000000', generation: 1, sessionId: 's' };
  await registerPhone(registration, secure.address, { account, sees: { personas: false, machines: false } });
  expect(await ways('http://localhost:4200')).toEqual({ isOpen: true, addresses: [secure] });
});
