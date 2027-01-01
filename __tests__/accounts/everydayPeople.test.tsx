/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../helpers/pageBesideServer';
import { fireEvent, screen } from '@testing-library/react';
import {
  browserOf, fieldOf, fill, isGone, joinTeam, NEW_PASSWORD, PASSWORD, PEOPLE, pick, pressAndLoad, send, type Send,
  session, signIn, signInAsSomebodyNew, signInOnceItCounts, signOut, startWherePeopleSignIn,
  turnSignInOff, turnSignInOn,
} from '../helpers/peopleWhoSignIn';
import { waitUntil } from '../helpers/waitFor';
import { buttonOf, found, openApp, press, wordsOf } from '../helpers/wholeApp';

startWherePeopleSignIn();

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
    await waitUntil(async () => {
      await signIn('Ben Ali', 'the one he no longer knows');
      return screen.queryByText('Too many wrong tries for this name. Wait a little, then try again.') !== null;
    }, { waitingFor: 'the next try to have to wait' });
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
});
