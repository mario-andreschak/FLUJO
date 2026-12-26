import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { app } from './app';
import { renderPage } from './appsPage';

jest.mock('next/navigation', () => {
  const { navigationOfTheWindow } = jest.requireActual<typeof import('../../navigationOfTheWindow')>('../../navigationOfTheWindow');
  let navigation: ReturnType<typeof navigationOfTheWindow> | undefined;
  const get = () => navigation ??= navigationOfTheWindow();
  return {
    useRouter: () => get().useRouter(), usePathname: () => get().usePathname(), useSearchParams: () => get().useSearchParams(),
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => <p>{children}</p> }));
jest.mock('remark-gfm', () => () => undefined);
jest.mock('@/frontend/components/Chat/McpAppFrame', () => () => null);
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ globalEnvVars: {} }) }));

configure({ defaultHidden: true });

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => window.localStorage.clear());
afterEach(() => jest.restoreAllMocks());

const CREDENTIAL = 'test-owner-credential';

/** The page of an app that needs an approval; `consent` answers what is asked with the credential. */
function openApp(errorCode: string, consent: (init: RequestInit) => { status: number; body: object }) {
  const { restart } = renderPage([app('mail')], {
    address: '/mcp?server=mail',
    statuses: { mail: { status: 'requires_approval', message: 'Owner approval required.', errorCode } },
  });
  const others = global.fetch;
  const asked: RequestInit[] = [];
  global.fetch = jest.fn(async (address, init) => {
    if (!String(address).includes('/host-consent')) return others(address, init);
    asked.push(init!);
    const { status, body } = consent(init!);
    return { ok: status < 300, status, json: async () => body } as Response;
  });
  return { restart, asked };
}

const askWith = async (credential: string) => {
  fireEvent.click(await screen.findByRole('button', { name: 'Allow this app…' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Access code of the owner'), { target: { value: credential } });
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Show what it starts' })); });
  return dialog;
};

it('allows an app beside the sentence that says it needs that, after showing what it starts', async () => {
  const { restart, asked } = openApp('HOST_CONSENT_REQUIRED', () => (
    { status: 200, body: { policyDigest: 'digest', command: '/bin/node', args: ['/apps/mail.js'], cwd: '/apps' } }));
  const dialog = await askWith(CREDENTIAL);
  expect(await within(dialog).findByText(/\/bin\/node \/apps\/mail\.js/)).toBeInTheDocument();
  expect(restart).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Allow it for 28 days' })); });
  await waitFor(() => expect(restart).toHaveBeenCalledWith('mail'));
  expect(asked.map(({ method, headers }) => [method ?? 'GET', new Headers(headers).get('authorization')]))
    .toEqual([['GET', `Bearer ${CREDENTIAL}`], ['POST', `Bearer ${CREDENTIAL}`]]);
  expect(JSON.parse(String(asked[1].body))).toMatchObject({ runtimeHome: 'host', reviewedDigest: 'digest' });
});

it.each([
  [401, 'This access code is wrong, too old or was taken back.'],
  [503, 'Nobody can allow apps in this FLUJO, because its owner has no access code. Delete this app and add it again to use it here.'],
])('says why it could not be allowed (%i)', async (status, words) => {
  openApp('HOST_SOURCE_CHANGED', () => ({ status, body: {} }));
  const dialog = await askWith('wrong');
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(words);
});

it('offers no approval where none would help', async () => {
  openApp('ISOLATION_UNAVAILABLE', () => ({ status: 200, body: {} }));
  await screen.findByRole('button', { name: 'Try again' });
  expect(screen.queryByRole('button', { name: 'Allow this app…' })).not.toBeInTheDocument();
});
