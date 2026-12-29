import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import OwnerLoginPage from '@/app/owner/login/page';
import AppWrapper from '@/frontend/components/AppWrapper';
import WorkspaceBootstrap from '@/frontend/components/WorkspaceBootstrap';

const mockReplace = jest.fn();
const mockRefresh = jest.fn();
let mockPathname = '/owner/login';
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ replace: mockReplace, refresh: mockRefresh }),
}));
jest.mock('@/frontend/components/WorkspaceBootstrap', () => ({
  __esModule: true, default: jest.fn(() => <div data-testid="workspace-bootstrap" />),
}));
jest.mock('@/frontend/contexts/I18nContext', () => ({
  ...jest.requireActual('@/frontend/contexts/I18nContext'),
  I18nProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/frontend/components/AmbientWorld/LivingWorldGate', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/AvatarWorld/AvatarPanelBridge', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ AskFlujoProvider: () => null }));
jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn() }) }));

const answer = (status: number, body: unknown = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
const OPEN = answer(200, { workspaces: [{ name: 'default-workspace' }] });
const OWNER_NEEDED = answer(401, { error: 'Authentication required.' });
const PERSON_NEEDED = answer(401, { code: 'ACCOUNT_SIGN_IN_REQUIRED' });
const NOBODY_YET = answer(200, { mode: 'on', user: null, installMode: 'container' });

/** `signIn` answers the sign-in; after a good one FLUJO is open. */
function serve(before: Response, signIn?: () => Response | Promise<Response>) {
  let isSignedIn = false;
  const posts: [string, RequestInit][] = [];
  global.fetch = jest.fn(async (address: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'POST') return isSignedIn ? OPEN : String(address) === '/api/accounts/session' ? NOBODY_YET : before;
    posts.push([String(address), init]);
    const reply = await signIn!();
    isSignedIn = reply.ok;
    return reply;
  });
  return posts;
}
const type = async (label: RegExp, value: string) => { fireEvent.change(await screen.findByLabelText(label), { target: { value } }); };
const signIn = () => fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

const savedFetch = global.fetch;
beforeEach(() => {
  jest.clearAllMocks();
  mockPathname = '/owner/login';
  window.history.replaceState({}, '', '/owner/login');
});
afterEach(() => { global.fetch = savedFetch; jest.restoreAllMocks(); });

test('renders sign-in before protected workspace/bootstrap providers', async () => {
  serve(OWNER_NEEDED);
  render(<AppWrapper><OwnerLoginPage /></AppWrapper>);
  expect(await screen.findByLabelText(/^Access code of the owner/)).toBeInTheDocument();
  expect(WorkspaceBootstrap).not.toHaveBeenCalled();
});

test('only the exact sign-in page bypasses workspace bootstrap', () => {
  mockPathname = '/';
  render(<AppWrapper><div>ordinary page</div></AppWrapper>);
  expect(WorkspaceBootstrap).toHaveBeenCalled();
  expect(screen.getByTestId('workspace-bootstrap')).toBeInTheDocument();
});

test.each([
  ['/chat?workspace=team-b', '/chat?workspace=team-b'],
  ['//attacker.test/steal', '/'],
  ['/\\attacker.test/steal', '/'],
])('whoever is signed in already goes straight on to the page they wanted (%s)', async (wanted, opened) => {
  window.history.replaceState({}, '', `/owner/login?returnTo=${encodeURIComponent(wanted)}`);
  serve(OPEN);
  render(<OwnerLoginPage />);
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith(opened));
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
});

test('exchanges a transient credential, clears it and goes on without browser storage', async () => {
  let done!: (reply: Response) => void;
  const posts = serve(OWNER_NEEDED, () => new Promise((resolve) => { done = resolve; }));
  const store = jest.spyOn(Storage.prototype, 'setItem');
  render(<OwnerLoginPage />);
  await type(/^Access code of the owner/, 'synthetic-owner-bearer');
  signIn();
  const busy = await screen.findByRole('button', { name: /Signing in/ });
  fireEvent.submit(busy.closest('form')!);
  expect(posts).toEqual([['/api/owner/session', { method: 'POST', credentials: 'same-origin', headers: { Authorization: 'Bearer synthetic-owner-bearer' } }]]);
  done(answer(200));
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/'));
  expect(store).not.toHaveBeenCalled();
});

test.each([
  [401, 'wrong, too old or was taken back'],
  [403, 'does not count here'],
  [503, 'does not work right now'],
])('says why the owner does not get in (%s), without server diagnostics or the credential', async (status, words) => {
  serve(OWNER_NEEDED, () => answer(status, { error: 'synthetic-private-path-or-secret' }));
  render(<OwnerLoginPage />);
  await type(/^Access code of the owner/, 'invalid-private-bearer');
  signIn();
  expect(await screen.findByRole('alert')).toHaveTextContent(words);
  expect(screen.getByLabelText(/^Access code of the owner/)).toHaveValue('');
  expect(screen.queryByText(/synthetic-private/)).not.toBeInTheDocument();
});

test('a person who leaves the page while it signs in is not taken along', async () => {
  let done!: (reply: Response) => void;
  serve(PERSON_NEEDED, () => new Promise((resolve) => { done = resolve; }));
  const { unmount } = render(<OwnerLoginPage />);
  await type(/^Name/, 'ada');
  await type(/^Password/, 'a long enough test password');
  signIn();
  await screen.findByRole('button', { name: /Signing in/ });
  unmount();
  done(answer(200));
  await new Promise(process.nextTick);
  expect(mockReplace).not.toHaveBeenCalled();
});

test.each([
  ['an owner', OWNER_NEEDED, /^Access code of the owner/, () => OWNER_NEEDED],
  ['a person', PERSON_NEEDED, /^Password/, () => answer(200, { mode: 'on', user: null })],
])('says to %s that the browser did not keep the sign-in, and lets them try again', async (_who, before, field, whoIsIt) => {
  global.fetch = jest.fn(async (address: RequestInfo | URL, init?: RequestInit) => (
    init?.method === 'POST' ? answer(200) : String(address).endsWith('/session') ? whoIsIt() : before));
  render(<OwnerLoginPage />);
  await type(field, 'a long enough test password');
  fireEvent.submit(screen.getByLabelText(field).closest('form')!);
  expect(await screen.findByRole('alert')).toHaveTextContent('Allow cookies for this address');
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  expect(mockReplace).not.toHaveBeenCalled();
});

describe('people with accounts of their own (#574)', () => {
  test('sign in with name and password and get the page they came from', async () => {
    window.history.replaceState({}, '', `/owner/login?returnTo=${encodeURIComponent('/flows?workspace=ada-private')}`);
    const posts = serve(PERSON_NEEDED, () => answer(200, { user: { id: 'u_1' } }));
    render(<OwnerLoginPage />);
    expect(await screen.findByRole('heading', { name: 'Sign in to FLUJO' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Access code of the owner/)).not.toBeInTheDocument();
    expect(screen.queryByText('Set up the first owner')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
    await type(/^Name/, 'ada');
    await type(/^Password/, 'a long enough test password');
    signIn();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/flows?workspace=ada-private'));
    expect(posts[0][0]).toBe('/api/accounts/session');
    expect(posts[0][1].body).toBe(JSON.stringify({ name: 'ada', password: 'a long enough test password' }));
  });

  test('read at the password that it is wrong, and what to do about a forgotten one', async () => {
    serve(PERSON_NEEDED, () => answer(401, { error: 'x', code: 'SIGN_IN_FAILED' }));
    render(<OwnerLoginPage />);
    await type(/^Name/, 'ada');
    await type(/^Password/, 'wrong test password');
    signIn();
    expect(await screen.findByRole('alert')).toHaveTextContent('The name or password is not right.');
    expect(screen.getByLabelText(/^Password/)).toHaveValue('');
    expect(mockReplace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'I forgot my password' }));
    expect(await screen.findByText('docker compose exec flujo node scripts/accounts-cli.mjs reset-password <name>')).toBeInTheDocument();
  });

  test('says why nobody can sign in while the list of people is not there', async () => {
    serve(answer(503, { code: 'ACCOUNTS_DAMAGED', problem: 'damaged', installMode: 'npm' }));
    render(<OwnerLoginPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The list of people of this FLUJO cannot be read');
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
  });
});
