/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../helpers/pageBesideServer';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { getStoredWorkspacePreference } from '@/frontend/utils/workspaceSelection';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';
import { buttonOf, found, keepSignIns, openApp, openBrowser, press, wordsOf } from '../helpers/wholeApp';

jest.setTimeout(180_000);

const PASSWORD = 'seven wet stones in the river';
const NEW_PASSWORD = 'nine dry stones on the hill';

let flujo: RealChatServer;
let forgetSignIns: () => void;
let ask: typeof fetch;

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

/** What a page asks of FLUJO, without the page. */
const send = (method: string, address: string, body?: unknown) => fetch(address, {
  method, ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

type Send = typeof send;
/** The same from the browser of somebody at another computer. */
async function browserOf(name: string): Promise<Send> {
  const Cookie = (await ask('/api/accounts/session', { method: 'POST', body: JSON.stringify({ name, password: PASSWORD }) })).headers.get('set-cookie')!.split(';')[0];
  return (method, address, body) => ask(address, { method, headers: { Cookie, 'Content-Type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) });
}
/** Sign-in is on, and the browser of this test belongs to somebody who was just added. The owner has the other one. */
async function signInAsSomebodyNew(name: string): Promise<{ owner: Send; id: string }> {
  await send('POST', '/api/accounts/mode', { enabled: true, name: 'owner', password: PASSWORD });
  const owner = await browserOf('owner');
  const { user } = await (await owner('POST', '/api/accounts/users', { name, displayName: name, password: PASSWORD })).json();
  await send('POST', '/api/accounts/session', { name, password: PASSWORD });
  return { owner, id: user.id };
}
/** The person of this browser is in a team with a workspace of its own. */
async function joinTeam(owner: Send, userId: string, team: string, workspace: string): Promise<void> {
  const { team: { id: teamId } } = await (await owner('POST', '/api/accounts/teams', { name: team })).json();
  await owner('POST', '/api/workspaces', { name: workspace, teamId });
  await owner('PATCH', '/api/accounts/teams', { teamId, member: { userId, role: 'member' } });
}
const isGone = (find: () => unknown, what: string) => waitUntil(() => !find(), { waitingFor: `${what} to go` });

const PEOPLE = '/settings?section=users';
const fieldOf = (name: string | RegExp) => found(() => screen.queryAllByLabelText<HTMLInputElement>(name)[0], `the field "${name}"`);
const fill = async (name: string, text: string) => { fireEvent.change(await fieldOf(name), { target: { value: text } }); };

async function signIn(name: string, password: string): Promise<void> {
  await fill('Name', name);
  await fill('Password', password);
  await press('Sign in');
  await waitUntil(() => !screen.queryByRole('button', { name: 'Signing in …' }), { waitingFor: 'the answer to the sign-in' });
}
/** After a wrong password the next try counts a moment later. */
async function signInOnceItCounts(name: string, password: string): Promise<void> {
  await waitUntil(async () => {
    await signIn(name, password);
    return (await session()).user !== null;
  }, { waitingFor: `${name} to be in` });
}

/** Presses this, after which the browser loads the page anew. */
async function pressAndLoad(name: string, isDone: () => Promise<boolean>, address = PEOPLE): Promise<void> {
  await press(name);
  await waitUntil(isDone, { waitingFor: `FLUJO to have done "${name}"` });
  await openApp(address);
}
const session = async () => (await fetch('/api/accounts/session')).json() as Promise<{ mode: string; user: { name: string } | null }>;

async function turnSignInOn(name: string, password: string): Promise<void> {
  await openApp(PEOPLE);
  await fill('Your sign-in name', name);
  await fill('Password', password);
  await fill('Repeat password', password);
  await pressAndLoad('Turn on sign-in', async () => (await session()).user !== null);
}
async function turnSignInOff(): Promise<void> {
  await press('Turn off sign-in for several people');
  await pressAndLoad('Yes, turn it off', async () => (await session()).mode === 'off');
}

async function signOut(address = PEOPLE): Promise<void> {
  await openApp(address);
  await pressAndLoad('Sign out', async () => (await session()).user === null);
}
const pick = async (from: string, name: string | RegExp) => {
  await press(from);
  fireEvent.click(await found(() => screen.queryByRole('menuitem', { name }), `"${name}" in "${from}"`));
};

describe('everyday work where people sign in', () => {
  it('a person who turns sign-in on comes in with the name and password typed last', async () => {
    await turnSignInOn('owner', PASSWORD);
    await wordsOf(/Signed in as/);
    await pressAndLoad('Sign out', async () => (await session()).user === null);
    await signIn('owner', 'seven wet stones in the sea');
    await wordsOf('The name or password is not right.');
    await press('I forgot my password');
    await wordsOf(/reset-password <name>/);
    await signInOnceItCounts('owner', PASSWORD);
    await wordsOf(/Signed in as/);

    await turnSignInOff();
    await turnSignInOn('owner', NEW_PASSWORD);
    await wordsOf(/Signed in as/);
    await send('PATCH', '/api/accounts/session', { oldPassword: NEW_PASSWORD, password: PASSWORD });
  });

  it('somebody who is added comes in, also after a forgotten password, and reaches nothing of others', async () => {
    await send('POST', '/api/accounts/mode', { enabled: true, name: 'owner', password: PASSWORD });
    await openApp(PEOPLE);
    await press('Add a person');
    await fill('Name', 'Ben Ali');
    await fill('Password', 'ben');
    await press('Add person');
    await wordsOf('Use a password of at least 15 characters.');
    await fill('Password', PASSWORD);
    await press('Add person');
    await wordsOf('Ben Ali can sign in now, with the name ben-ali.');

    await signOut();
    for (const wrong of ['first wrong password', 'second wrong password', 'third wrong password']) {
      await signIn('Ben Ali', wrong);
    }
    await wordsOf('Too many wrong tries for this name. Wait a little, then try again.');
    await signIn('owner', PASSWORD);
    await pick('More for Ben Ali', 'Set a new password…');
    await fill('New password', NEW_PASSWORD);
    await press('Save password');
    await wordsOf('Saved a new password for Ben Ali.');

    await signOut();
    await signIn('Ben Ali', NEW_PASSWORD);
    await waitUntil(async () => (await session()).user !== null, { waitingFor: 'Ben to be in with the new password' });
    await openApp(`${PEOPLE}&workspace=ben-ali`);
    await wordsOf(/Signed in as/);
    for (const name of ['Add a person', 'Turn off sign-in for several people']) expect(screen.queryByRole('button', { name })).toBeNull();
    await openApp('/fleet');
    await wordsOf('Only an admin may see and change this.');
    for (const [method, address] of [
      ['GET', '/api/accounts/users'], ['GET', '/api/flow?workspace=default-workspace'], ['POST', '/api/accounts/mode'], ['GET', '/api/fleet/links'],
    ]) {
      const { status } = await send(method, address, method === 'POST' ? { enabled: false } : undefined);
      expect([address, [403, 404].includes(status)]).toEqual([address, true]);
    }
    await openApp('/?workspace=default-workspace');
    await wordsOf(/default-workspace.*was not found/);
  });

  it('a sign-in that ends while somebody writes covers the page, and nothing that was typed is lost', async () => {
    const { owner, id } = await signInAsSomebodyNew('carla');
    await openApp('/?workspace=carla');
    fireEvent.input(await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the message box'), { target: { value: 'A long thought' } });
    await owner('PATCH', '/api/accounts/users', { id, password: NEW_PASSWORD });
    await wordsOf('Your sign-in has ended.');
    await buttonOf('Copy my text');
    await signIn('carla', NEW_PASSWORD);
    await isGone(() => screen.queryByText('Your sign-in has ended.'), 'the sign-in');
    expect(await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the message box')).toHaveValue('A long thought');
  });

  it('somebody is invited to a team, may only look at first, and changes things as soon as the owner lets them', async () => {
    const { owner, id } = await signInAsSomebodyNew('dora');
    const { team } = await (await owner('POST', '/api/accounts/teams', { name: 'Garden' })).json();
    await owner('POST', '/api/workspaces', { name: 'garden', teamId: team.id });
    await openApp('/?workspace=dora');
    await owner('PATCH', '/api/accounts/teams', { teamId: team.id, member: { userId: id, role: 'viewer', invite: true } });
    await wordsOf('owner invites you to Garden.');
    await press('Accept the invitation to Garden');
    await wordsOf('You are in Garden now.');

    await openApp('/settings?section=running&workspace=garden');
    await wordsOf('You can look here. Ask an owner of the team if you want to change something.');
    await waitUntil(() => screen.queryAllByRole('switch').length > 0, { waitingFor: 'the settings' });
    for (const control of screen.getAllByRole('switch')) expect(control).toBeDisabled();
    await owner('PATCH', '/api/accounts/teams', { teamId: team.id, member: { userId: id, role: 'member' } });
    await isGone(() => screen.queryByText(/You can look here/), 'the sentence');
    await waitUntil(() => screen.getAllByRole('switch').some(control => !control.hasAttribute('disabled')), { waitingFor: 'a switch to work' });
  });

  it('a member finds every part of the settings, and one sentence where only others may change something', async () => {
    const { owner, id } = await signInAsSomebodyNew('emil');
    await joinTeam(owner, id, 'Kitchen', 'kitchen');
    for (const [part, sentence] of [
      ['updates', 'Only an admin may see and change this.'],
      ['folderAccess', 'Only the owner or an admin of this workspace may change this.'],
      ['network', 'Only an admin may see and change this.'],
      ['backup', 'Only the owner or an admin of this workspace may see and change this.'],
      ['agentCapacity', 'Only an admin may see and change this.'],
    ]) {
      await openApp(`/settings?section=${part}&workspace=kitchen`);
      await wordsOf(sentence);
      await isGone(() => document.querySelector('main [aria-busy="true"], main [role="progressbar"]'), `the waiting in "${part}"`);
      expect([part, screen.queryAllByRole('alert').map(({ textContent }) => textContent)]).toEqual([part, []]);
    }
  });

  it('a person signs out a lost computer, and a program only works as long as its token counts', async () => {
    await signInAsSomebodyNew('finn');
    const lost = await browserOf('finn');
    const isIn = async (who: Send) => (await (await who('GET', '/api/accounts/session')).json()).user !== null;
    await openApp(`${PEOPLE}&workspace=finn`);
    await press('Sign out on A device without a name');
    await waitUntil(async () => !(await isIn(lost)), { waitingFor: 'the lost computer to be signed out' });
    expect(await isIn(send)).toBe(true);

    await press('Your API tokens');
    await fill('Token label', 'my script');
    await press('Create token');
    await wordsOf('Copy this token now. It is not shown again.');
    const { value: token } = await fieldOf('New token');
    const models = async () => (await ask('/v1/models?workspace=finn', { headers: { Authorization: `Bearer ${token}` } })).status;
    expect(await models()).toBe(200);
    await press('Revoke my script');
    await waitUntil(async () => await models() === 401, { waitingFor: 'the token to count no more' });
  });

  it('somebody hears who deleted their workspace and brings it back', async () => {
    const { owner } = await signInAsSomebodyNew('gerda');
    await openApp('/?workspace=gerda');
    await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the message box');
    expect((await owner('DELETE', '/api/workspaces', { name: 'gerda' })).status).toBe(200);
    await wordsOf(/gerda.*deleted/i);
    await press('Bring it back');
    await isGone(() => screen.queryByRole('dialog'), 'the page over the workspace');
    expect((await send('GET', '/api/flow?workspace=gerda')).status).toBe(200);
  });

  it('when the list of people is gone every page says so, and goes on with what was typed once it is back', async () => {
    await signInAsSomebodyNew('hanna');
    const list = path.join(process.env.FLUJO_DATA_DIR!, 'accounts');
    await openApp('/?workspace=hanna');
    fireEvent.input(await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the message box'), { target: { value: 'Still here' } });
    await fs.rename(list, `${list}-away`);
    await wordsOf('The list of people of this FLUJO is missing');
    expect((await send('GET', '/api/flow?workspace=hanna')).status).toBe(503);
    await fs.rename(`${list}-away`, list);
    await isGone(() => screen.queryByText('The list of people of this FLUJO is missing'), 'the page about the list');
    expect(await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the message box')).toHaveValue('Still here');
  });

  it('keys with a password wait for it after a restart, for whoever may open them, and the chats can be read meanwhile', async () => {
    const { owner, id } = await signInAsSomebodyNew('ines');
    await joinTeam(owner, id, 'Office', 'office');
    await send('POST', '/api/accounts/session', { name: 'owner', password: PASSWORD });
    await openApp('/settings?section=encryption&workspace=office');
    await fill('New password', 'the keys of the office');
    await fill('Confirm password', 'the keys of the offices');
    await press('Protect with this password');
    await wordsOf('Passwords do not match.');
    await fill('Confirm password', 'the keys of the office');
    await press('Protect with this password');
    await wordsOf('Your keys are protected now.');

    await flujo.restart();
    await send('POST', '/api/accounts/session', { name: 'ines', password: PASSWORD });
    await openApp('/models?workspace=office');
    await wordsOf('The keys of office are locked');
    await wordsOf(/^owner can unlock them\./);
    await press('Read the chats meanwhile');
    await wordsOf(/^The keys of office are locked\./);
    await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the message box');
    await press('Unlock');
    await fill('Password of office', 'the keys of the house');
    await press('Unlock');
    await wordsOf('That is not the password of office.');
    await (await browserOf('owner'))('POST', '/api/encryption/secure?workspace=office', { action: 'authenticate', password: 'the keys of the office' });
    await isGone(() => screen.queryByText('The keys of office are locked'), 'the lock');
  });

  it('a member reads who may use the computer, and is no longer refused once an admin lets everybody use an app', async () => {
    const { owner, id } = await signInAsSomebodyNew('jan');
    await joinTeam(owner, id, 'Workshop', 'workshop');
    await openApp('/mcp?workspace=workshop');
    await press('Add an app');
    fireEvent.change(await fieldOf(/^What do you need/), { target: { value: 'npx -y some-app' } });
    await press(/^Add the app this command starts/);
    await wordsOf(/This app runs as a program on the computer of FLUJO\..*Nothing was saved\./);

    await openApp('/mcp?workspace=workshop&app=bash');
    await wordsOf(/^This app reaches every file on the computer it runs on\./);
    const use = () => send('POST', '/api/mcp/servers/bash/tools/bash?workspace=workshop', { args: { command: 'echo here' } }).then(answer => answer.text());
    expect(await use()).toContain('reaches every file');

    await send('POST', '/api/accounts/session', { name: 'owner', password: PASSWORD });
    await openApp('/mcp?workspace=workshop');
    await wordsOf(/^jan wanted to use “Commands” here\./);
    await press('Let everybody here use it');
    await isGone(() => screen.queryByText(/^jan wanted to use/), 'the question');
    await send('POST', '/api/accounts/session', { name: 'jan', password: PASSWORD });
    expect(await use()).not.toContain('reaches every file');
    await openApp('/mcp?workspace=workshop&app=bash');
    await wordsOf('Everybody here can use it');
  });

  it('somebody without a workspace is told who can help, and FLUJO opens by itself once they have one', async () => {
    const { owner, id } = await signInAsSomebodyNew('kai');
    await owner('DELETE', '/api/workspaces', { name: 'kai' });
    await send('DELETE', '/api/accounts/news', { workspace: 'kai' });
    await openApp('/');
    await wordsOf('There is no workspace you can open at the moment.');
    await buttonOf('Sign in as someone else');
    await joinTeam(owner, id, 'Garage', 'garage');
    await waitUntil(() => getStoredWorkspacePreference() === 'garage', { waitingFor: 'FLUJO to open the new workspace' });
    await openApp('/');
    await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the message box');

    await owner('PATCH', '/api/accounts/users', { id, disabled: true });
    await wordsOf('Your sign-in has ended.');
    await signIn('kai', PASSWORD);
    expect((await session()).user).toBeNull();
  });

  it('a new first person made at this computer comes in and finds everything again', async () => {
    await signInAsSomebodyNew('lena');
    const list = path.join(process.env.FLUJO_DATA_DIR!, 'accounts');
    await fs.rename(list, `${list}-away`);
    await openApp('/');
    await wordsOf('The list of people of this FLUJO is missing');
    await fill('Your sign-in name', 'owner');
    await fill('Password', PASSWORD);
    await fill('Repeat password', PASSWORD);
    await press('Make this person');
    await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the message box');
    const { workspaces } = await (await send('GET', '/api/workspaces')).json();
    expect(workspaces.map(({ name }: { name: string }) => name)).toEqual(expect.arrayContaining(['default-workspace', 'lena']));
    await fs.rm(`${list}-away`, { recursive: true, maxRetries: 10, retryDelay: 100 });
  });
});
