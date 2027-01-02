import { cleanup, fireEvent, screen } from '@testing-library/react';
import { fieldsInReach } from './browserParts';
import { RealChatServer } from './realChatServer';
import { waitUntil } from './waitFor';
import { found, keepSignIns, openApp, openBrowser, press } from './wholeApp';

export const PASSWORD = 'seven wet stones in the river';
export const NEW_PASSWORD = 'nine dry stones on the hill';

let ask: typeof fetch;

/** What a page asks of FLUJO, without the page. */
export const send = (method: string, address: string, body?: unknown) => fetch(address, {
  method, ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

export type Send = typeof send;
/** The same from the browser of somebody at another computer. */
export async function browserOf(name: string): Promise<Send> {
  const Cookie = (await ask('/api/accounts/session', { method: 'POST', body: JSON.stringify({ name, password: PASSWORD }) })).headers.get('set-cookie')!.split(';')[0];
  return (method, address, body) => ask(address, { method, headers: { Cookie, 'Content-Type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) });
}
/** What a program asks with the API token of a person. */
export const askWithToken = (token: string, address: string) => ask(address, { headers: { Authorization: `Bearer ${token}` } });
/** Sign-in is on, and the browser of this test belongs to somebody who was just added. The owner has the other one. */
export async function signInAsSomebodyNew(name: string): Promise<{ owner: Send; id: string }> {
  await send('POST', '/api/accounts/mode', { enabled: true, name: 'owner', password: PASSWORD });
  const owner = await browserOf('owner');
  const { user } = await (await owner('POST', '/api/accounts/users', { name, displayName: name, password: PASSWORD })).json();
  await send('POST', '/api/accounts/session', { name, password: PASSWORD });
  return { owner, id: user.id };
}
/** The person of this browser is in a team with a workspace of its own. */
export async function joinTeam(owner: Send, userId: string, team: string, workspace: string): Promise<void> {
  const { team: { id: teamId } } = await (await owner('POST', '/api/accounts/teams', { name: team })).json();
  await owner('POST', '/api/workspaces', { name: workspace, teamId });
  await owner('PATCH', '/api/accounts/teams', { teamId, member: { userId, role: 'member' } });
}
export const isGone = (find: () => unknown, what: string) => waitUntil(() => !find(), { waitingFor: `${what} to go` });

export const PEOPLE = '/settings?section=users';
export const fieldOf = (name: string | RegExp) => found(() => fieldsInReach(name)[0], `the field "${name}"`);
export const fill = async (name: string, text: string) => { fireEvent.change(await fieldOf(name), { target: { value: text } }); };

export async function signIn(name: string, password: string): Promise<void> {
  await fill('Name', name);
  await fill('Password', password);
  await press('Sign in');
  await waitUntil(() => !screen.queryByRole('button', { name: 'Signing in …' }), { waitingFor: 'the answer to the sign-in' });
}
/** After a wrong password the next try counts a moment later. */
export async function signInOnceItCounts(name: string, password: string): Promise<void> {
  await waitUntil(async () => {
    await signIn(name, password);
    return (await session()).user !== null;
  }, { waitingFor: `${name} to be in` });
}

/** Presses this, after which the browser loads the page anew. */
export async function pressAndLoad(name: string, isDone: () => Promise<boolean>, address = PEOPLE): Promise<void> {
  await press(name);
  await waitUntil(isDone, { waitingFor: `FLUJO to have done "${name}"` });
  await openApp(address);
}
export const session = async () => (await fetch('/api/accounts/session')).json() as Promise<{ mode: string; user: { name: string } | null }>;

export async function turnSignInOn(name: string, password: string): Promise<void> {
  await openApp(PEOPLE);
  await fill('Your sign-in name', name);
  await fill('Password', password);
  await fill('Repeat password', password);
  await pressAndLoad('Turn on sign-in', async () => (await session()).user !== null);
}
export async function turnSignInOff(): Promise<void> {
  await press('Turn off sign-in for several people');
  await pressAndLoad('Yes, turn it off', async () => (await session()).mode === 'off');
}

export async function signOut(address = PEOPLE): Promise<void> {
  await openApp(address);
  await pressAndLoad('Sign out', async () => (await session()).user === null);
}
export const pick = async (from: string, name: string | RegExp) => {
  await press(from);
  fireEvent.click(await found(() => screen.queryByRole('menuitem', { name }), `"${name}" in "${from}"`));
};

/** One FLUJO for the rows of a file, where nobody signs in at the start of each. Call this at the top of the file. */
export function startWherePeopleSignIn(): { restart(): Promise<void> } {
  jest.setTimeout(180_000);
  let flujo: RealChatServer;
  let forgetSignIns: () => void;
  beforeAll(async () => {
    Object.assign(process.env, { NO_UPDATE_NOTIFIER: '1', FLUJO_TELEMETRY_URL: 'http://127.0.0.1:9' });
    flujo = await RealChatServer.start();
    ask = globalThis.fetch;
    forgetSignIns = keepSignIns();
  });
  beforeEach(openBrowser);
  afterEach(async () => {
    cleanup();
    await send('POST', '/api/accounts/session', { name: 'owner', password: PASSWORD });
    await send('POST', '/api/accounts/mode', { enabled: false });
    expect(await session()).toMatchObject({ mode: 'off' });
  });
  afterAll(async () => {
    forgetSignIns();
    await flujo.close();
  });
  return { restart: async () => { await flujo.restart(); } };
}
