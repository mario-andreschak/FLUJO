import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n';
import { resetMultiUserModeCache, signedInPerson } from '@/frontend/services/sharedItems';
import { showDetails } from '../../helpers/showDetails';
import UserAccountsSettings from '@/frontend/components/Settings/UserAccountsSettings';

const PASSWORD = 'a long enough test password';
const fetchMock = jest.fn();
const originalFetch = global.fetch;

const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
type Route = (body: unknown) => ReturnType<typeof answer>;

function serve(routes: Record<string, Route>) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const route = routes[key];
    if (!route) throw new Error(`unexpected request ${key}`);
    return route(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
  });
}

const ada = { id: 'u_ada', name: 'ada', displayName: 'Ada', role: 'admin', hostAccess: true, disabled: false, createdAt: 1 };
const bob = { id: 'u_bob', name: 'bob', displayName: 'Bob', role: 'member', hostAccess: false, disabled: false, createdAt: 2 };

const click = (name: string | RegExp, role = 'button') => fireEvent.click(screen.getByRole(role, { name }));
const openFold = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
async function fromMenuOf(name: string, action: string) {
  fireEvent.click(await screen.findByRole('button', { name }));
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
}
async function pick(field: string | RegExp, option: string) {
  fireEvent.mouseDown(await screen.findByRole('combobox', { name: field }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}
const fillIn = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));

beforeEach(() => { jest.clearAllMocks(); resetMultiUserModeCache(); global.fetch = fetchMock; window.history.replaceState(null, '', '/settings'); localStorage.clear(); });
afterAll(() => { global.fetch = originalFetch; });

test('while multi-user mode is off it explains the option and turns it on with the form values', async () => {
  const turnOn = jest.fn<ReturnType<Route>, [unknown]>(() => answer(200, { mode: 'on', user: ada }));
  serve({ 'GET /api/accounts/session': () => answer(200, { mode: 'off', user: null }), 'POST /api/accounts/mode': turnOn });
  const reloadPage = jest.fn();
  render(<UserAccountsSettings reloadPage={reloadPage} />);

  expect(await screen.findByText(/also if you are the only person using FLUJO/)).toBeInTheDocument();
  expect(screen.getByLabelText('Your sign-in name')).toHaveValue('owner');
  expect(screen.getByText(/everyone must sign in to use FLUJO/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Your sign-in name'), { target: { value: 'ada' } });
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Ada' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: PASSWORD } });
  fireEvent.change(screen.getByLabelText('Repeat password'), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole('button', { name: 'Turn on sign-in' }));

  await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
  expect(turnOn).toHaveBeenCalledWith({ enabled: true, name: 'ada', displayName: 'Ada', password: PASSWORD });
  expect(fetchMock).toHaveBeenCalledWith('/api/accounts/mode', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }));
});

test('asks only once who is signed in when the page has just asked, and again after a change', async () => {
  const session = jest.fn(() => answer(200, { mode: 'off', user: null }));
  serve({ 'GET /api/accounts/session': session });
  expect(await signedInPerson()).toBeUndefined();
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  expect(await screen.findByLabelText('Your sign-in name')).toBeInTheDocument();
  expect(session).toHaveBeenCalledTimes(1);
  await signedInPerson();
  expect(session).toHaveBeenCalledTimes(2);
});

test('does not send a password that is too short or not repeated the same', async () => {
  serve({ 'GET /api/accounts/session': () => answer(200, { mode: 'off', user: null }) });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  fireEvent.change(await screen.findByLabelText('Your sign-in name'), { target: { value: 'ada' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
  fireEvent.change(screen.getByLabelText('Repeat password'), { target: { value: 'short' } });
  fireEvent.click(screen.getByRole('button', { name: 'Turn on sign-in' }));
  expect(await screen.findByText('Use a password of at least 15 characters.')).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Password'), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole('button', { name: 'Turn on sign-in' }));
  expect(await screen.findByText('The two passwords are not the same.')).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'POST' }));
});

test('the owner of a FLUJO without accounts signs out here', async () => {
  const signOut = jest.fn(() => answer(503, { error: 'Owner authentication is unavailable.' }));
  serve({
    'GET /api/accounts/session': () => answer(200, { mode: 'off', user: null }),
    'GET /api/network-exposure': () => answer(200, { isSignInSetUp: true }),
    'DELETE /api/owner/session': signOut,
  });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
  await showDetails();
  expect(screen.getByText('Owner authentication is unavailable.')).toBeInTheDocument();
  expect(signOut).toHaveBeenCalledTimes(1);
});

test('shows where a person is signed in, and signs one place out', async () => {
  let devices = [
    { id: 's1', device: 'Windows · Edge', signedInAt: 1, usedAt: 2, isThis: true },
    { id: 's2', device: 'Android · Chrome', signedInAt: 1, usedAt: 2, isThis: false },
    { id: 's3', device: 'macOS · Safari', signedInAt: 1, usedAt: 2, isThis: false },
    { id: 's4', device: 'Linux · Firefox', signedInAt: 1, usedAt: 2, isThis: false },
  ];
  serve({
    'GET /api/accounts/session': () => answer(200, { mode: 'on', user: bob }),
    'GET /api/accounts/tokens': () => answer(200, { tokens: [] }),
    'GET /api/accounts/teams': () => answer(200, { teams: [], people: [] }),
    'GET /api/accounts/devices': () => answer(200, { devices }),
    'DELETE /api/accounts/devices': (body) => {
      const { id, others } = body as { id?: string; others?: boolean };
      devices = devices.filter(device => others ? device.isThis : device.id !== id);
      return answer(200, {});
    },
  });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  expect(await screen.findByText('Windows · Edge')).toBeInTheDocument();
  expect(screen.getByText('This device')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Sign out on Windows · Edge' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out on Android · Chrome' }));
  await waitFor(() => expect(screen.queryByText('Android · Chrome')).not.toBeInTheDocument());
  expect(screen.getByText('macOS · Safari')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }));
  await waitFor(() => expect(screen.queryByText('macOS · Safari')).not.toBeInTheDocument());
  expect(screen.queryByText('Linux · Firefox')).not.toBeInTheDocument();
  expect(screen.getByText('Windows · Edge')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Sign out everywhere else' })).not.toBeInTheDocument();
});

test('says at the sign-in name why turning it on is refused', async () => {
  serve({
    'GET /api/accounts/session': () => answer(200, { mode: 'off', user: null }),
    'POST /api/accounts/mode': () => answer(400, { error: 'Use a sign-in name of 1 to 64 lower-case letters.', code: 'SIGN_IN_NAME_UNUSABLE' }),
  });
  const reloadPage = jest.fn();
  render(<UserAccountsSettings reloadPage={reloadPage} />);
  fireEvent.change(await screen.findByLabelText('Your sign-in name'), { target: { value: 'Not Valid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: PASSWORD } });
  fireEvent.change(screen.getByLabelText('Repeat password'), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole('button', { name: 'Turn on sign-in' }));
  await waitFor(() => expect(screen.getByLabelText('Your sign-in name')).toHaveAccessibleDescription(expect.stringContaining('Write a name for signing in, from the letters a to z and digits.')));
  expect(reloadPage).not.toHaveBeenCalled();
});

test('a member sees who is signed in and their own tokens, and a new token is shown once', async () => {
  let tokens: object[] = [{ id: 'tok_1', label: 'Laptop script', scopes: ['openai:read', 'openai:execute'], issuedAt: 1, expiresAt: 4_102_444_800_000, revokedAt: null }];
  serve({
    'GET /api/accounts/session': () => answer(200, { mode: 'on', user: bob }),
    'GET /api/accounts/tokens': () => answer(200, { tokens }),
    'GET /api/accounts/teams': () => answer(200, { revision: 1, teams: [], people: [] }),
    'POST /api/accounts/tokens': body => {
      tokens = [...tokens, { id: 'tok_2', issuedAt: 2, expiresAt: 4_102_444_800_000, revokedAt: null, ...(body as { label: string; scopes: string[] }) }];
      return answer(201, { token: 'flo_v1_synthetic-test-token', record: tokens[1] });
    },
  });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);

  expect(await screen.findByText('Bob')).toBeInTheDocument();
  expect(screen.getByText(/Signed in as/)).toHaveTextContent('Signed in as Bob.');
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  await openFold('Your API tokens');
  expect(screen.getByText('Laptop script').closest('li')).toHaveTextContent('Use agents, AI models and apps');
  expect(screen.queryByRole('list', { name: 'People' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Turn off sign-in for several people' })).not.toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalledWith('/api/accounts/users', expect.anything());

  fireEvent.change(screen.getByLabelText('Token label'), { target: { value: 'Build server' } });
  expect(screen.getByRole('radio', { name: /Use agents, AI models and apps/ })).toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: /Everything you may do/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
  expect(await screen.findByDisplayValue('flo_v1_synthetic-test-token')).toBeInTheDocument();
  expect(screen.getByText('Copy this token now. It is not shown again.')).toBeInTheDocument();
  expect((await screen.findByText('Build server')).closest('li')).toHaveTextContent('Everything you may do');
  expect(screen.getByRole('radio', { name: /Use agents, AI models and apps/ })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(screen.queryByDisplayValue('flo_v1_synthetic-test-token')).not.toBeInTheDocument();
});

test('everybody changes their own password with the old one', async () => {
  const change = jest.fn<ReturnType<Route>, [unknown]>(() => answer(401, { error: 'The name or password is not right.', code: 'SIGN_IN_FAILED' }));
  serve({
    'GET /api/accounts/session': () => answer(200, { mode: 'on', user: bob }),
    'GET /api/accounts/tokens': () => answer(200, { tokens: [] }),
    'GET /api/accounts/teams': () => answer(200, {
      revision: 1, people: [],
      teams: [{ id: 't_sales', name: 'Sales', mayManage: false, myRole: 'member', myState: 'member', members: [], workspaces: ['default-workspace'], shownWorkspaces: ['default-workspace'] }],
    }),
    'PATCH /api/accounts/session': change,
  });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Change the password' }));
  expect(screen.getByText(/Main workspace/)).toBeInTheDocument();
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fill('Current password', 'the old one');
  fill('New password', PASSWORD);
  fill('Repeat password', PASSWORD);
  fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
  expect(await screen.findByText('The current password is not right.')).toBeInTheDocument();

  change.mockReturnValue(answer(200, { user: bob }));
  fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
  expect(await screen.findByText('The new password counts now. You stay signed in here.')).toBeInTheDocument();
  expect(change).toHaveBeenLastCalledWith({ oldPassword: 'the old one', password: PASSWORD });
  expect(screen.getByLabelText('Current password')).toHaveValue('');
});

const cleo = { id: 'u_cleo', name: 'cleo', displayName: 'Cleo', role: 'member', hostAccess: false, disabled: true, createdAt: 3 };

function serveAdmin(changes: [string, unknown][], extra: Record<string, Route> = {}) {
  const change = (method: string): Route => (body) => { changes.push([method, body]); return answer(200, { user: bob }); };
  serve({
    'GET /api/accounts/session': () => answer(200, { mode: 'on', user: ada }),
    'GET /api/accounts/tokens': () => answer(200, { tokens: [] }),
    'GET /api/accounts/teams': () => answer(200, { revision: 7, people: [], teams: [salesTeam({ mayManage: true, members: [member(ada, 'owner'), member(bob, 'member', 'invited')] })] }),
    'GET /api/accounts/users': () => answer(200, {
      revision: 7, me: ada.id, users: [ada, bob, cleo], teams: [{ id: 't_sales', name: 'Sales' }],
      workspaces: [
        { name: 'default-workspace', ownerType: 'user', ownerId: ada.id },
        { name: 'old-team', ownerType: null, ownerId: null },
        { name: 'bobs', ownerType: 'user', ownerId: bob.id },
      ],
    }),
    'POST /api/accounts/users': change('POST'), 'PATCH /api/accounts/users': change('PATCH'),
    'PUT /api/accounts/users': change('PUT'), 'DELETE /api/accounts/users': change('DELETE'),
    ...extra,
  });
}

test('each person has one row with where they belong, and only what can work is offered', async () => {
  serveAdmin([]);
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  const rows = within(await screen.findByRole('list', { name: 'People' })).getAllByRole('listitem');
  expect(rows.map(row => row.textContent)).toEqual([
    expect.stringContaining('Ada (you)Admin · in Sales · own workspace Main workspace'),
    expect.stringContaining('BobMember · invited to Sales · own workspace bobs'),
    expect.stringMatching(/CleoMember.*Turned off/),
  ]);
  const offered = async (name: string) => {
    click(`More for ${name}`);
    const names = (await screen.findAllByRole('menuitem')).map(({ textContent }) => textContent);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    return names;
  };
  expect(await offered('Ada')).toEqual(['Change the name…']);
  expect(await offered('Bob')).toEqual(['Change the name…', 'Set a new password…', 'Make admin', 'Let them use the computer FLUJO runs on', 'Turn off', 'Remove for good…']);
  expect(await offered('Cleo')).toEqual(['Change the name…', 'Set a new password…', 'Turn on', 'Remove for good…']);
});

test('an admin renames a person, sets a password, and what went wrong before is forgotten once something works', async () => {
  const changes: [string, unknown][] = [];
  serveAdmin(changes, { 'PUT /api/accounts/users': () => answer(500, { error: 'The disk is full.' }) });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  await openFold('Workspaces');
  await pick('old-team belongs to', 'Team: Sales');
  await showDetails();
  expect(await screen.findByText('The disk is full.')).toBeInTheDocument();

  await fromMenuOf('More for Bob', 'Change the name…');
  fillIn('Name', 'Robert');
  fillIn('Name for signing in', 'Robert K');
  click('Save');
  expect(await screen.findByText('Robert is the name now.')).toBeInTheDocument();
  expect(changes).toEqual([['PATCH', { id: bob.id, displayName: 'Robert', name: 'Robert K' }]]);
  expect(screen.queryByText('The disk is full.')).not.toBeInTheDocument();

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await fromMenuOf('More for Bob', 'Set a new password…');
  fillIn('New password', PASSWORD);
  click('Save password');
  await waitFor(() => expect(changes.at(-1)).toEqual(['PATCH', { id: bob.id, password: PASSWORD }]));
});

test('removing somebody asks where their own workspace goes', async () => {
  const changes: [string, unknown][] = [];
  serveAdmin(changes, { [`GET /api/accounts/automations?userId=${bob.id}`]: () => answer(200, { waiting: 2, canTakeOver: 2 }) });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  await fromMenuOf('More for Bob', 'Remove for good…');
  const question = await screen.findByRole('dialog', { name: 'Remove Bob for good?' });
  expect(question).toHaveTextContent('in the workspaces of the teams stay there');
  expect(within(question).getByRole('radiogroup', { name: 'bobs belongs to Bob alone. Where does it go?' })).toBeInTheDocument();
  expect(within(question).getByRole('radio', { name: 'To me, with everything inside' })).toBeChecked();
  click(/Delete it/, 'radio');
  click('Remove');
  expect(await screen.findByText('Bob is off the list.')).toBeInTheDocument();
  expect(await screen.findByText(/2 automations of Bob now wait/)).toBeInTheDocument();
  expect(changes).toEqual([['DELETE', { id: bob.id, deletesWorkspaces: true }]]);
});

test('somebody is added by the name people call them, in a team from the start', async () => {
  const changes: [string, unknown][] = [];
  serveAdmin(changes);
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  await openFold('Add a person');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ana Maria' } });
  expect(screen.getByLabelText('Name for signing in')).toHaveValue('ana-maria');
  fillIn('Password', PASSWORD);
  await pick('Team', 'Sales');
  click('Add person');
  expect(await screen.findByText('Ana Maria can sign in now, with the name ana-maria.')).toBeInTheDocument();
  expect(changes).toEqual([['POST', { name: 'ana-maria', displayName: 'Ana Maria', password: PASSWORD, role: 'member', hostAccess: false, teamId: 't_sales' }]]);
});

test('the second Kim gets a free name for signing in, and a taken one is offered with a free one', async () => {
  const changes: [string, unknown][] = [];
  serveAdmin(changes);
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  await openFold('Add a person');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Bob' } });
  expect(screen.getByLabelText('Name for signing in')).toHaveValue('bob-2');
  fillIn('Name for signing in', 'cleo');
  expect(screen.getByLabelText('Name for signing in')).toHaveAccessibleDescription(expect.stringContaining('Somebody else signs in with this name.'));
  click('Use cleo-2');
  expect(screen.getByLabelText('Name for signing in')).toHaveValue('cleo-2');
});

test('a name without Latin letters asks for one to sign in with, in its field', async () => {
  serveAdmin([]);
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  await openFold('Add a person');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: '王小明' } });
  fillIn('Password', PASSWORD);
  click('Add person');
  expect(screen.getByLabelText('Name for signing in')).toHaveAccessibleDescription(expect.stringContaining('Write a name for signing in, from the letters a to z and digits.'));
});

test('a refused password says why in its field, in the language of the person', async () => {
  localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
  serveAdmin([], { 'POST /api/accounts/users': () => answer(400, { error: 'This password is too easy to guess. Choose another one.', code: 'PASSWORD_TOO_EASY' }) });
  render(<I18nProvider><UserAccountsSettings reloadPage={jest.fn()} /></I18nProvider>);
  await openFold('Person hinzufügen');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Eva' } });
  fillIn('Passwort', 'passwordpassword');
  click('Person hinzufügen');
  await waitFor(() => expect(screen.getByLabelText('Passwort')).toHaveAccessibleDescription(expect.stringContaining('Dieses Passwort ist leicht zu erraten.')));
});

test('many people stand in order and are searched, and a link opens the list at one of them', async () => {
  const many = Array.from({ length: 30 }, (_, index) => ({ ...bob, id: `u_${index}`, name: `kim${index}`, displayName: `Kim ${30 - index}` }));
  serveAdmin([], { 'GET /api/accounts/users': () => answer(200, { revision: 7, me: ada.id, users: [...many, ada], teams: [], workspaces: [] }) });
  window.history.replaceState(null, '', '/settings?section=users&person=Ada');
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  const names = async () => within(await screen.findByRole('list', { name: 'People' })).getAllByRole('listitem').map(row => row.textContent);
  expect(await names()).toEqual([expect.stringContaining('Ada (you)')]);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
  expect((await names())[0]).toContain('Ada (you)');
  expect((await names())[1]).toContain('Kim 1');
  const add = screen.getByRole('button', { name: 'Add a person' });
  expect(add.compareDocumentPosition(screen.getByRole('list', { name: 'People' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('the Main workspace stays when its owner is removed, and the question says so', async () => {
  serveAdmin([], { 'GET /api/accounts/users': () => answer(200, {
    revision: 7, me: ada.id, users: [ada, bob], teams: [],
    workspaces: [{ name: 'default-workspace', ownerType: 'user', ownerId: bob.id }, { name: 'one', ownerType: 'user', ownerId: bob.id }, { name: 'two', ownerType: 'user', ownerId: bob.id }],
  }) });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  await fromMenuOf('More for Bob', 'Remove for good…');
  const question = await screen.findByRole('dialog', { name: 'Remove Bob for good?' });
  expect(question).toHaveTextContent('The Main workspace always stays. It goes to you, with everything inside.');
  expect(within(question).getByRole('radio', { name: /^Delete them/ })).toBeInTheDocument();
});

test('a workspace gets its new owner with one choice, and sign-in can be turned off', async () => {
  const changes: [string, unknown][] = [];
  serveAdmin(changes);
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  await openFold('Workspaces');
  expect(screen.getByRole('combobox', { name: 'old-team belongs to' })).toHaveTextContent('Unassigned (admins only)');
  await pick('old-team belongs to', 'Bob');
  await waitFor(() => expect(changes).toEqual([['PUT', { workspace: 'old-team', ownerId: bob.id, ownerType: 'user' }]]));
  expect(await screen.findByText('old-team now belongs to Bob.')).toBeInTheDocument();

  click('Turn off sign-in for several people');
  expect(screen.getByText(/Nothing is deleted. Everyone is signed out/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Yes, turn it off' })).toBeInTheDocument();
});

const member = (person: { id: string; name: string; displayName: string }, role: string, state = 'member') =>
  ({ userId: person.id, name: person.name, displayName: person.displayName, role, state });
const salesTeam = (overrides: Record<string, unknown> = {}) => ({
  id: 't_sales', name: 'Sales', createdAt: 1, myRole: 'member', myState: 'member', mayManage: false,
  members: [member(ada, 'owner'), member(bob, 'member')], workspaces: ['sales-ws'], ...overrides,
});

function serveTeams(user: typeof bob, teams: () => unknown, people: unknown[], extra: Record<string, Route> = {}) {
  serve({
    'GET /api/accounts/session': () => answer(200, { mode: 'on', user }),
    'GET /api/accounts/tokens': () => answer(200, { tokens: [] }),
    'GET /api/accounts/teams': () => answer(200, { revision: 3, teams: teams(), people }),
    ...extra,
  });
}

test('a member sees their team, its workspaces and roles in plain words, without controls to change it', async () => {
  serveTeams(bob, () => [salesTeam()], []);
  render(<UserAccountsSettings reloadPage={jest.fn()} />);

  const team = await screen.findByRole('region', { name: 'Team Sales' });
  expect(team).toHaveTextContent('Your role: Member. You can change and run things. Workspaces of this team: sales-ws.');
  const members = within(within(team).getByRole('list', { name: 'Members of Sales' })).getAllByRole('listitem');
  expect(members.map(row => row.textContent)).toEqual([expect.stringMatching(/AdaOwner$/), expect.stringMatching(/Bob \(you\)Member$/)]);
  expect(within(team).queryAllByRole('button')).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Make a team' })).not.toBeInTheDocument();
});

test('a viewer only looks: no buttons to change the team', async () => {
  serveTeams(cleo, () => [salesTeam({ myRole: 'viewer', members: [member(ada, 'owner'), member(cleo, 'viewer')] })], []);
  render(<UserAccountsSettings reloadPage={jest.fn()} />);

  const team = await screen.findByRole('region', { name: 'Team Sales' });
  expect(team).toHaveTextContent('Your role: Viewer. You can only look.');
  expect(within(team).queryAllByRole('button')).toHaveLength(0);
  expect(within(team).queryByRole('combobox')).not.toBeInTheDocument();
});

test('a team owner adds, invites, re-roles and removes people and makes a team workspace', async () => {
  const patches: unknown[] = [];
  const created: unknown[] = [];
  serveTeams(ada, () => [salesTeam({ myRole: 'owner', mayManage: true })], [ada, bob, cleo], {
    'PATCH /api/accounts/teams': body => { patches.push(body); return answer(200, { team: salesTeam() }); },
    'POST /api/workspaces': body => { created.push(body); return answer(201, { workspace: { name: 'sales-2' }, workspaces: [] }); },
    'GET /api/accounts/users': () => answer(200, { revision: 3, me: ada.id, users: [ada, bob, cleo], teams: [], workspaces: [] }),
  });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);

  await openFold('Teams');
  click('Add somebody…');
  await pick('Who', 'Cleo cleo');
  await pick('Role', 'Viewer');
  click('Invite (they accept first)', 'radio');
  click('Add to team');
  await waitFor(() => expect(patches).toEqual([{ teamId: 't_sales', member: { userId: cleo.id, role: 'viewer', invite: true } }]));
  expect(await screen.findByText('Invited Cleo. They join once they accept.')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  const [, bobInTeam] = screen.getAllByRole('button', { name: 'More for Bob' });
  fireEvent.click(bobInTeam);
  click('Role: Viewer', 'menuitem');
  await waitFor(() => expect(patches).toContainEqual({ teamId: 't_sales', member: { userId: bob.id, role: 'viewer' } }));

  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  fireEvent.click(bobInTeam);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
  await waitFor(() => expect(patches).toContainEqual({ teamId: 't_sales', member: { userId: bob.id, remove: true } }));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(patches.at(-1)).toEqual({ teamId: 't_sales', member: { userId: bob.id, role: 'member' } }));

  await fromMenuOf('More for the team Sales', 'New workspace for the team…');
  fillIn('Name', 'sales-2');
  click('Create');
  await waitFor(() => expect(created).toEqual([{ name: 'sales-2', teamId: 't_sales' }]));
  expect(await screen.findByRole('button', { name: 'Open sales-2' })).toBeInTheDocument();
});

test('an invited person accepts the invitation', async () => {
  let state = 'invited';
  const patches: unknown[] = [];
  serveTeams(cleo, () => [salesTeam({ myRole: 'viewer', myState: state, members: [member(ada, 'owner'), member(cleo, 'viewer', state)] })], [], {
    'PATCH /api/accounts/teams': body => { patches.push(body); state = 'member'; return answer(200, { team: salesTeam() }); },
  });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);

  expect(await screen.findByText(/You are invited to the team/)).toHaveTextContent('You are invited to the team Sales as viewer: you can only look.');
  expect(screen.queryByRole('region', { name: 'Team Sales' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Accept the invitation to Sales' }));
  await waitFor(() => expect(patches).toEqual([{ teamId: 't_sales', answer: 'accept' }]));
  expect(await screen.findByRole('region', { name: 'Team Sales' })).toBeInTheDocument();
  expect(screen.queryByText(/You are invited to the team/)).not.toBeInTheDocument();
});

test('an admin makes a team, and deletes one with its workspaces in good hands until Undo', async () => {
  const posts: unknown[] = [];
  const deletions: unknown[] = [];
  let teams = [salesTeam({ myRole: null, myState: null, mayManage: true })];
  serveTeams(ada, () => teams, [ada, bob], {
    'POST /api/accounts/teams': body => { posts.push(body); return answer(201, { team: salesTeam() }); },
    'DELETE /api/accounts/teams': body => { deletions.push(body); teams = []; return answer(200, {}); },
    'GET /api/accounts/users': () => answer(200, { revision: 3, me: ada.id, users: [ada, bob], teams: [{ id: 't_sales', name: 'Sales' }], workspaces: [] }),
  });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);

  await openFold('Teams');
  expect(screen.getByRole('region', { name: 'Team Sales' })).toHaveTextContent('You are not in this team. As an admin you can still manage it.');
  click('Make a team');
  fillIn('Team name', 'Support');
  await pick('First owner (optional)', 'Bob');
  click('Make team');
  await waitFor(() => expect(posts).toEqual([{ name: 'Support', ownerUserId: bob.id }]));
  expect(await screen.findByText('Made the team Support.')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  await fromMenuOf('More for the team Sales', 'Delete the team…');
  expect(await screen.findByRole('dialog')).toHaveTextContent('The workspace sales-ws gets a new owner, with everything inside.');
  expect(screen.getByRole('combobox', { name: 'New owner' })).toHaveTextContent('Ada (you)');
  await pick('New owner', 'Bob');
  click('Delete team');
  await waitFor(() => expect(deletions).toEqual([{ teamId: 't_sales', workspacesTo: bob.id }]));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Team Sales' })).not.toBeInTheDocument());
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(posts.at(-1)).toEqual({ name: 'Sales', again: {
    workspaces: ['sales-ws'],
    members: [{ userId: ada.id, role: 'owner', state: 'member' }, { userId: bob.id, role: 'member', state: 'member' }],
  } }));
});

test('says what waits because a person is turned off, and lets it go on for oneself', async () => {
  let waiting = 3;
  serve({
    'GET /api/accounts/session': () => answer(200, { mode: 'on', user: ada }),
    'GET /api/accounts/devices': () => answer(200, { devices: [] }),
    'GET /api/accounts/tokens': () => answer(200, { tokens: [] }),
    'GET /api/accounts/teams': () => answer(200, { teams: [], people: [] }),
    'GET /api/accounts/users': () => answer(200, { revision: 1, me: ada.id, users: [ada, { ...bob, disabled: true }], teams: [], workspaces: [] }),
    'GET /api/accounts/automations?userId=u_bob': () => answer(200, { waiting, canTakeOver: waiting }),
    'POST /api/accounts/automations': () => { waiting = 0; return answer(200, { takenOver: 3 }); },
  });
  render(<UserAccountsSettings reloadPage={jest.fn()} />);
  expect(await screen.findByText('3 automations of Bob now wait, because Bob may not run things there any more.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Take them over' }));
  expect(await screen.findByText('3 automations now run for you.')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText(/now wait/)).not.toBeInTheDocument());
});
