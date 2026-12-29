/**
 * Settings has six groups and one search. Every part has its place in the address (`/settings?section=users`), also
 * under the names of earlier versions: links, bookmarks and the reload after turning sign-in on or off depend on it.
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import Settings from '@/frontend/components/Settings';
import { PLACES } from '@/frontend/components/Settings/places';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n';
import { translate } from '@/frontend/i18n/messages';
import { chooseOption } from '../../helpers/chooseOption';

const mockStorage = { isLoading: false };
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => mockStorage }));
let mockAddress = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockAddress) }));

function mockPart(name: string) {
  return { __esModule: true, default: ({ open }: { open: boolean }) => <p>{name}{open ? ' unfolded' : ''}</p> };
}
jest.mock('@/frontend/components/Settings/AccessSettings', () => mockPart('access'));
jest.mock('@/frontend/components/Settings/AfterRestartSettings', () => mockPart('afterRestart'));
jest.mock('@/frontend/components/Settings/AgentCapacitySettings', () => mockPart('agentCapacity'));
jest.mock('@/frontend/components/Settings/AddressSettings', () => mockPart('address'));
jest.mock('@/frontend/components/Settings/AppearanceSettings', () => mockPart('appearance'));
jest.mock('@/frontend/components/Settings/ApprovalSettings', () => mockPart('approvals'));
jest.mock('@/frontend/components/Settings/AppsKeptReadySettings', () => ({
  ...jest.requireActual('@/frontend/components/Settings/AppsKeptReadySettings'), ...mockPart('mcpStartup'),
}));
jest.mock('@/frontend/components/Settings/BringInSettings', () => mockPart('bringIn'));
jest.mock('@/frontend/components/Settings/CreateBackupSettings', () => mockPart('backup'));
jest.mock('@/frontend/components/Settings/DataFolderSettings', () => mockPart('dataFolder'));
jest.mock('@/frontend/components/Settings/EncryptionSettings', () => mockPart('encryption'));
jest.mock('@/frontend/components/Settings/FileStatesSettings', () => mockPart('fileStates'));
jest.mock('@/frontend/components/Settings/GlobalEnvSettings', () => mockPart('globalEnv'));
jest.mock('@/frontend/components/Settings/KeepAwakeSettings', () => mockPart('keepAwake'));
jest.mock('@/frontend/components/Settings/LimitSettings', () => mockPart('limits'));
jest.mock('@/frontend/components/Settings/NetworkExposureSettings', () => mockPart('network'));
jest.mock('@/frontend/components/Settings/MonthAmountSettings', () => mockPart('monthAmount'));
jest.mock('@/frontend/components/Settings/NotificationSettings', () => mockPart('chatNotes'));
jest.mock('@/frontend/components/Settings/RestoreBackupSettings', () => mockPart('restore'));
jest.mock('@/frontend/components/Settings/RuntimeEnvironmentSettings', () => mockPart('runtimeEnv'));
jest.mock('@/frontend/components/Settings/SpeechRecognitionSettings', () => mockPart('speech'));
jest.mock('@/frontend/components/Settings/StorageUsageSettings', () => mockPart('storageUsage'));
jest.mock('@/frontend/components/Settings/TransferSettings', () => mockPart('transfer'));
jest.mock('@/frontend/components/Settings/UltrateamSettings', () => mockPart('ultrateam'));
jest.mock('@/frontend/components/Settings/UpdateSettings', () => mockPart('updates'));
jest.mock('@/frontend/components/Settings/UsageSignalSettings', () => mockPart('privacy'));
jest.mock('@/frontend/components/Settings/UserAccountsSettings', () => mockPart('users'));
jest.mock('@/frontend/components/Settings/WebsitesSettings', () => mockPart('websites'));

const page = () => <I18nProvider><Settings /></I18nProvider>;
const headings = () => screen.queryAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
const search = (text: string) => act(async () => {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: text } });
});

const partsGrow = new Set<() => void>();
const originalFetch = global.fetch;
afterAll(() => { global.fetch = originalFetch; });
beforeEach(() => {
  mockStorage.isLoading = false;
  window.localStorage.clear();
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => [{ name: 'acme-crm', shownName: 'Acme' }] })) as never;
  mockAddress = '';
  Element.prototype.scrollIntoView = jest.fn();
  global.ResizeObserver = class {
    constructor(private readonly told: () => void) {}
    observe() { partsGrow.add(this.told); }
    disconnect() { partsGrow.delete(this.told); }
    unobserve() {}
  } as unknown as typeof ResizeObserver;
});

it('opens with the first group and leads to the others', () => {
  const push = jest.spyOn(window.history, 'pushState').mockImplementation(() => undefined);
  render(page());
  const groups = within(screen.getByRole('navigation', { name: 'Groups of settings', hidden: true }));
  expect(groups.getAllByRole('link', { hidden: true }).map((link) => link.textContent)).toEqual([
    'General', 'Notifications and sound', 'Privacy and access', 'Storage and backup', 'People', 'Running and limits',
  ]);
  expect(groups.getByRole('link', { name: 'General', hidden: true })).toHaveAttribute('aria-current', 'page');
  expect(headings()).toEqual(['Appearance', 'Updates']);
  fireEvent.click(groups.getByRole('link', { name: 'People', hidden: true }));
  expect(push).toHaveBeenCalledWith(expect.anything(), '', '/settings?section=people');
  push.mockRestore();
});

it('shows another group with the click, not when Next follows the address', () => {
  const before = window.location.pathname;
  window.history.replaceState(null, '', '/settings');
  render(page());
  fireEvent.click(screen.getByRole('link', { name: 'Storage and backup', hidden: true }));
  expect(headings()).toContain('Make a backup');
  window.history.replaceState(null, '', before);
});

it.each(PLACES.map(({ id, group }) => [id, group]))('opens %s from its address, unfolded', (id, group) => {
  mockAddress = `section=${id}`;
  render(page());
  expect(document.getElementById(id)).toHaveFocus();
  expect(document.getElementById(id)).toHaveTextContent('unfolded');
  expect(screen.getByRole('link', { current: 'page', hidden: true })).toHaveAttribute('href', `/settings?section=${group}`);
});

it('stays at the part of its address while the ones above are still being read, until the person scrolls', () => {
  mockAddress = 'section=network';
  render(page());
  const scrolled = jest.mocked(Element.prototype.scrollIntoView);
  partsGrow.forEach((grow) => grow());
  expect(scrolled.mock.contexts).toEqual([document.getElementById('network'), document.getElementById('network')]);
  fireEvent.wheel(window);
  expect(partsGrow.size).toBe(0);
});

it.each([
  ['theme', 'appearance'], ['language', 'appearance'], ['modelAccess', 'folderAccess'], ['chatFiles', 'limits'], ['experimental', 'limits'],
])('still opens the address %s of earlier versions', (earlier, now) => {
  mockAddress = `section=${earlier}`;
  render(page());
  expect(document.getElementById(now)).toHaveFocus();
});

it('offers the groups as one choice where a list has no room', async () => {
  const push = jest.spyOn(window.history, 'pushState').mockImplementation(() => undefined);
  render(page());
  await chooseOption('Groups of settings', 'Storage and backup');
  expect(push).toHaveBeenCalledWith(expect.anything(), '', '/settings?section=storage');
  push.mockRestore();
});

it('opens the first group for an address nobody knows', () => {
  mockAddress = 'section=no-such-section';
  render(page());
  expect(headings()).toEqual(['Appearance', 'Updates']);
});

it('finds a setting in every group by what stands in it, unfolded, and says how many', async () => {
  render(page());
  await search('backup');
  expect(headings()).toEqual(expect.arrayContaining(['Make a backup', 'Bring back a backup']));
  expect(screen.getByText('backup unfolded')).toBeInTheDocument();
  expect(await screen.findByText(`${headings().length} matches`, { selector: '[role="status"]' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { current: 'page', hidden: true })).not.toBeInTheDocument();
  await search('dark');
  expect(headings()).toEqual(['Appearance']);
  expect(await screen.findByText('1 match', { selector: '[role="status"]' })).toBeInTheDocument();
});

const titleOf = (id: string, locale: 'en' | 'de') => translate(locale, PLACES.find((section) => section.id === id)!.title);

it.each([
  ['en', 'dark mode', 'appearance'], ['en', 'language', 'appearance'], ['en', 'version', 'updates'], ['en', 'microphone', 'speech'],
  ['en', 'folder access', 'folderAccess'], ['en', 'network access', 'network'], ['en', 'passphrase', 'encryption'], ['en', 'telemetry', 'privacy'],
  ['en', 'disk space', 'storageUsage'], ['en', 'snapshots', 'fileStates'], ['en', 'export', 'backup'], ['en', 'import', 'restore'], ['en', 'import', 'bringIn'], ['en', 'Claude Code', 'bringIn'], ['en', 'Codex', 'bringIn'], ['de', 'ChatGPT', 'bringIn'],
  ['en', 'new computer', 'transfer'], ['en', 'login', 'users'], ['en', 'multiple users', 'users'], ['en', 'parallel', 'agentCapacity'], ['en', 'standby', 'keepAwake'], ['de', 'Ruhezustand', 'keepAwake'], ['en', 'tool server startup', 'mcpStartup'],
  ['en', 'power cut', 'afterRestart'], ['en', 'context management', 'limits'], ['en', 'factory', 'ultrateam'], ['en', 'global variables', 'globalEnv'],
  ['en', 'environment variables', 'runtimeEnv'], ['en', 'FLUJO_FS_ROOTS', 'runtimeEnv'], ['en', 'certificate', 'runtimeEnv'], ['en', 'acme', 'mcpStartup'], ['en', 'cors', 'websites'],
  ['de', 'Dunkelmodus', 'appearance'], ['de', 'Benachrichtigungen', 'chatNotes'], ['de', 'Netzwerkzugriff', 'network'], ['de', 'Verschlüsselung', 'encryption'],
  ['de', 'Datenschutz', 'privacy'], ['de', 'Festplatte', 'storageUsage'], ['de', 'Datensicherung', 'backup'], ['de', 'Konten', 'users'],
  ['de', 'Umgebungsvariablen', 'runtimeEnv'], ['de', 'globale Variablen', 'globalEnv'], ['de', 'Kontext', 'limits'], ['de', 'dark mode', 'appearance'],
  ['en', 'budget', 'monthAmount'],
  ['en', 'spending', 'monthAmount'],
  ['de', 'Ausgaben', 'monthAmount'],
] as const)('finds in %s with "%s" the section %s', async (locale, query, id) => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  render(page());
  await search(query);
  expect(headings()).toContain(titleOf(id, locale));
});

it('leads to what people look for here although it stands somewhere else', async () => {
  render(page());
  await search('tutorial');
  expect(headings()).toEqual(['Somewhere else in FLUJO']);
  expect(screen.getByRole('link', { name: 'Tour through FLUJO' })).toHaveAttribute('href', '/docs#tour');
  await search('ollama api key');
  expect(screen.getByRole('link', { name: 'Your AI models' })).toHaveAttribute('href', '/models');
});

it('draws no setting before the saved ones are known, then leads to the addressed one', () => {
  mockStorage.isLoading = true;
  mockAddress = 'section=updates';
  const { rerender } = render(page());
  expect(headings()).toEqual([]);
  mockStorage.isLoading = false;
  rerender(page());
  expect(document.getElementById('updates')).toHaveFocus();
});

it('says who may, in the place of what the person may not', () => {
  const here = { name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [] };
  knownWorkspaces.set([{ ...here, may: ['read', 'edit', 'run'] }]);
  render(page());
  expect(screen.getByText(/^appearance/)).toBeInTheDocument();
  expect(screen.queryByText(/^updates/)).not.toBeInTheDocument();
  expect(screen.getByText('Only an admin may see and change this.')).toBeInTheDocument();
  act(() => knownWorkspaces.set([here]));
  expect(screen.getByText(/^updates/)).toBeInTheDocument();
});

it('says so when nothing fits and goes back to the group', async () => {
  render(page());
  await search('zzz');
  expect(headings()).toEqual(['No setting found']);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear the search' })); });
  expect(headings()).toEqual(['Appearance', 'Updates']);
});
