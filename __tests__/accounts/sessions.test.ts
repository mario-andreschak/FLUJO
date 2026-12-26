/** How long a sign-in lasts, where a person is signed in, and what ends it (#2195). */
import { DELETE as signOutOn, GET as listDevices } from '@/app/api/accounts/devices/route';
import { changeUser } from '@/backend/services/accounts/admin';
import { nameOfDevice } from '@/backend/services/accounts/deviceName';
import { hashPassword } from '@/backend/services/accounts/passwords';
import { createAccountSession, resolveSessionPrincipal, sessionCookieHeader } from '@/backend/services/accounts/sessions';
import { mutateAccounts } from '@/backend/services/accounts/store';
import type { AccountUser, SignedInDevice } from '@/shared/types/accounts';
import { TEST_LOG_N, useTemporaryDataDir } from './helpers';

const DAY = 24 * 60 * 60_000;
const HOST = 'localhost:4200';
const PHONE = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const LAPTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';

const ask = (token: string, method = 'GET', body?: unknown) => new Request(`http://${HOST}/api/accounts/devices`, {
  method, headers: { host: HOST, origin: `http://${HOST}`, cookie: `flujo-session=${token}` }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const isIn = async (token: string, now = Date.now()) => await resolveSessionPrincipal(ask(token), now) !== null;
const devicesFor = async (token: string): Promise<SignedInDevice[]> => (await (await listDevices(ask(token))).json()).devices;

let anna: AccountUser;
let ben: AccountUser;
let restore: () => Promise<void>;
beforeEach(async () => {
  ({ restore } = await useTemporaryDataDir());
  const passwordHash = await hashPassword('a long enough test passphrase', TEST_LOG_N);
  const person = (name: string, role: AccountUser['role']): AccountUser => ({
    id: `u_${name.padEnd(20, '0')}`, name, displayName: name, passwordHash, role, hostAccess: true, disabled: false, generation: 1, createdAt: 1,
  });
  anna = person('anna', 'admin');
  ben = person('ben', 'member');
  await mutateAccounts(() => ({ schemaVersion: 1, enabled: true, revision: 0, users: [anna, ben], apiTokens: [], teams: [], workspaces: {} }));
});
afterEach(() => restore());

it('lasts as long as FLUJO is used, and ends 30 days after the last use', async () => {
  const start = Date.now();
  const { token } = await createAccountSession(anna, PHONE, start);
  for (let day = 20; day <= 200; day += 20) expect(await isIn(token, start + day * DAY)).toBe(true);
  expect(await isIn(token, start + 229 * DAY)).toBe(true);
  expect(await isIn(token, start + 260 * DAY)).toBe(false);
});

it('leaves the cookie to the browser for longer than a sign-in rests', () => {
  const maxAge = Number(/Max-Age=(\d+)/.exec(sessionCookieHeader(ask('x'), 'x'))![1]);
  expect(maxAge).toBeGreaterThan((30 * DAY) / 1000);
});

it('lists where a person is signed in, and signs one place out', async () => {
  const { token: phone } = await createAccountSession(anna, PHONE);
  const { token: laptop } = await createAccountSession(anna, LAPTOP);
  const { token: bens } = await createAccountSession(ben, LAPTOP);

  const [here, other, ...more] = await devicesFor(laptop);
  expect(here).toMatchObject({ device: 'Windows · Edge', isThis: true });
  expect(other).toMatchObject({ device: 'Android · Chrome', isThis: false });
  expect(more).toEqual([]);

  expect((await signOutOn(ask(bens, 'DELETE', { id: other.id }))).status).toBe(200);
  expect(await isIn(phone)).toBe(true);
  expect((await signOutOn(ask(laptop, 'DELETE', { id: other.id }))).status).toBe(200);
  expect(await isIn(phone)).toBe(false);
  expect(await isIn(laptop)).toBe(true);
  expect((await listDevices(ask(phone))).status).toBe(401);
});

it('ends everywhere else at once, for that person only', async () => {
  const [phone, tablet, laptop] = await Promise.all([PHONE, PHONE, LAPTOP].map(async (device) => (await createAccountSession(anna, device)).token));
  const { token: bens } = await createAccountSession(ben, LAPTOP);
  expect(await (await signOutOn(ask(laptop, 'DELETE', { others: true }))).json()).toEqual({ signedOut: 2 });
  expect(await Promise.all([phone, tablet, laptop, bens].map((token) => isIn(token)))).toEqual([false, false, true, true]);
  expect(await devicesFor(laptop)).toHaveLength(1);
  expect((await signOutOn(ask(laptop, 'DELETE', {}))).status).toBe(400);
});

it.each([
  ['a new password', { password: 'another long test passphrase' }],
  ['the account turned off', { disabled: true }],
  ['the computer of FLUJO taken away', { hostAccess: false }],
])('ends every sign-in of a person at once: %s', async (_what, change) => {
  const { token } = await createAccountSession(ben, PHONE);
  const { token: annas } = await createAccountSession(anna, PHONE);
  await changeUser(ben.id, change, anna.id);
  expect(await isIn(token)).toBe(false);
  expect(await isIn(annas)).toBe(true);
});

it('ends the sign-ins of an admin who is one no longer, and of nobody who gets more', async () => {
  const { token } = await createAccountSession(ben, PHONE);
  await changeUser(ben.id, { role: 'admin' }, anna.id);
  expect(await isIn(token)).toBe(true);
  await changeUser(ben.id, { role: 'member' }, anna.id);
  expect(await isIn(token)).toBe(false);
});

it.each([
  [PHONE, 'Android · Chrome'],
  [LAPTOP, 'Windows · Edge'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', 'iPhone · Safari'],
  ['curl/8.9', undefined],
  [null, undefined],
])('names a device by its system and browser', (userAgent, name) => {
  expect(nameOfDevice(userAgent)).toBe(name);
});
