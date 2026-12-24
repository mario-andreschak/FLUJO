/**
 * Settings has six groups and one search. Every part has its place in the address (`/settings?section=users`), also
 * under the names of earlier versions: links, bookmarks and the reload after turning sign-in on or off depend on it.
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import Settings from '@/frontend/components/Settings';
import { SECTIONS } from '@/frontend/components/Settings/sections';
import { chooseOption } from '../../helpers/chooseOption';

let mockAddress = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockAddress) }));

const mockPart = (name: string) => ({ __esModule: true, default: ({ open }: { open: boolean }) => <p>{name}{open ? ' unfolded' : ''}</p> });
jest.mock('@/frontend/components/Settings/AccessSettings', () => mockPart('access'));
jest.mock('@/frontend/components/Settings/AgentCapacitySettings', () => mockPart('agentCapacity'));
jest.mock('@/frontend/components/Settings/AppearanceSettings', () => mockPart('appearance'));
jest.mock('@/frontend/components/Settings/AppsKeptReadySettings', () => mockPart('mcpStartup'));
jest.mock('@/frontend/components/Settings/CreateBackupSettings', () => mockPart('backup'));
jest.mock('@/frontend/components/Settings/EncryptionSettings', () => mockPart('encryption'));
jest.mock('@/frontend/components/Settings/FileStatesSettings', () => mockPart('fileStates'));
jest.mock('@/frontend/components/Settings/GlobalEnvSettings', () => mockPart('globalEnv'));
jest.mock('@/frontend/components/Settings/LimitSettings', () => mockPart('limits'));
jest.mock('@/frontend/components/Settings/NetworkExposureSettings', () => mockPart('network'));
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

const page = () => <I18nProvider><Settings /></I18nProvider>;
const headings = () => screen.queryAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
const search = (text: string) => act(async () => {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: text } });
});

beforeEach(() => {
  mockAddress = '';
  Element.prototype.scrollIntoView = jest.fn();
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
  expect(push).toHaveBeenCalledWith(null, '', '/settings?section=people');
  push.mockRestore();
});

it.each(SECTIONS.map(({ id, group }) => [id, group]))('opens %s from its address, unfolded', (id, group) => {
  mockAddress = `section=${id}`;
  render(page());
  expect(document.getElementById(id)).toHaveFocus();
  expect(document.getElementById(id)).toHaveTextContent('unfolded');
  expect(screen.getByRole('link', { current: 'page', hidden: true })).toHaveAttribute('href', `/settings?section=${group}`);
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
  await act(async () => chooseOption('Groups of settings', 'Storage and backup'));
  expect(push).toHaveBeenCalledWith(null, '', '/settings?section=storage');
  push.mockRestore();
});

it('opens the first group for an address nobody knows', () => {
  mockAddress = 'section=no-such-section';
  render(page());
  expect(headings()).toEqual(['Appearance', 'Updates']);
});

it('finds a setting in every group by what stands in it, unfolded, and says how many', async () => {
  render(page());
  await search('back');
  expect(headings()).toEqual(expect.arrayContaining(['Make a backup', 'Bring back a backup']));
  expect(screen.getByText('backup unfolded')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(`${headings().length} matches`);
  expect(screen.queryByRole('link', { current: 'page', hidden: true })).not.toBeInTheDocument();
  await search('dark');
  expect(headings()).toEqual(['Appearance']);
  expect(screen.getByRole('status')).toHaveTextContent('1 match');
});

it('says so when nothing fits and goes back to the group', async () => {
  render(page());
  await search('zzz');
  expect(headings()).toEqual([]);
  expect(screen.getByText('No setting found')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear the search' })); });
  expect(headings()).toEqual(['Appearance', 'Updates']);
});
