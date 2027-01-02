/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../helpers/pageBesideServer';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fireEvent, screen } from '@testing-library/react';
import { getStoredWorkspacePreference } from '@/frontend/utils/workspaceSelection';
import {
  browserOf, fieldOf, fill, isGone, joinTeam, PASSWORD, send, session, signIn, signInAsSomebodyNew, startWherePeopleSignIn,
} from '../helpers/peopleWhoSignIn';
import { waitUntil } from '../helpers/waitFor';
import { buttonOf, found, openApp, press, wordsOf } from '../helpers/wholeApp';

const flujo = startWherePeopleSignIn();

describe('what goes away, is locked or has to be allowed where people sign in', () => {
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
    await openApp('/settings?section=encryption&workspace=office');
    await fill('Current password', 'the keys of the office');
    await fill('New password', 'the new keys of the office');
    await fill('Confirm password', 'the new kexs of the office');
    await press('Change password');
    await wordsOf('Passwords do not match.');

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
