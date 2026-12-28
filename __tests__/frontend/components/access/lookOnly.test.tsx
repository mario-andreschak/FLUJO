import { act, fireEvent, render, screen } from '@testing-library/react';
import { Switch, TextField } from '@mui/material';
import LookOnly, { ForOneself, LookOnlyNotice } from '@/frontend/access/LookOnly';
import Needs from '@/frontend/access/Needs';
import GlobalReferenceEditor from '@/frontend/components/shared/GlobalReferenceEditor';
import { Field, MainButton, MoreMenu, QuietButton, Sidebar, TabbedContent } from '@/frontend/components/ui';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import type { WorkspaceRight } from '@/shared/types/accounts';

jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), usePathname: () => '/', useRouter: () => mockRouter }));
const mockRouter = { prefetch: jest.fn() };

const allow = (may?: WorkspaceRight[]) => knownWorkspaces.set([{ name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [], may }]);
const LINE = 'You can look here. Ask an owner of the team if you want to change something.';

const page = (
  <LookOnly>
    <LookOnlyNotice />
    <TextField label="Task" />
    <Switch slotProps={{ input: { 'aria-label': 'Is on' } }} />
    <MainButton>Save</MainButton>
    <MainButton href="/chat">Open</MainButton>
    <GlobalReferenceEditor ariaLabel="Instructions" value="Write it." onChange={() => undefined} />
    <Field type="search" label="Find" />
    <QuietButton changes>Add</QuietButton>
    <QuietButton>Compare</QuietButton>
    <MoreMenu label="More" items={[
      { key: 'link', label: 'Copy link', onSelect: () => undefined, onlyLooks: true },
      { key: 'delete', label: 'Delete', onSelect: () => undefined },
      { key: 'tests', label: 'All tests', href: '/harness' },
    ]} />
    <ForOneself><TextField label="Search" /></ForOneself>
    <Needs right="admin"><button>Make a backup</button></Needs>
    <Needs right="admin" isShown><TextField label="Folders" /></Needs>
  </LookOnly>
);

beforeEach(() => {
  window.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
});
afterEach(() => act(() => allow()));

it('shows a person who may only look everything, with fields and switches off and one line why', () => {
  allow(['read']);
  render(page);
  expect(screen.getByText(LINE)).toBeInTheDocument();
  expect(screen.getByLabelText('Task')).toBeDisabled();
  expect(screen.getByRole('switch', { name: 'Is on' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(screen.getByRole('link', { name: 'Open' })).toBeEnabled();
  expect(screen.getByLabelText('Search')).toBeEnabled();
  expect(screen.getByLabelText('Find')).toBeEnabled();
  expect(screen.getByLabelText('Instructions')).toHaveAttribute('contenteditable', 'false');
  expect(screen.getByLabelText('Instructions')).toHaveAttribute('aria-readonly', 'true');
  expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Compare' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  expect(screen.getAllByRole('menuitem').map(({ textContent }) => textContent)).toEqual(['All tests', 'Copy link']);
});

it('lets a person who may only look choose between the parts of a page on a phone too', () => {
  window.matchMedia = (query: string) => ({ matches: query.includes('max-width'), media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  allow(['read']);
  const onSelect = jest.fn();
  render(
    <LookOnly>
      <TabbedContent label="Parts" tabs={[{ key: 'list', label: 'List' }, { key: 'day', label: 'Day' }]} selected="list" onSelect={onSelect}>Content</TabbedContent>
    </LookOnly>,
  );
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Parts' }));
  fireEvent.click(screen.getByRole('option', { name: 'Day' }));
  expect(onSelect).toHaveBeenCalledWith('day');
});

it('puts the sentence who may in the place of what only an admin of the workspace may do', () => {
  allow(['read', 'edit', 'run']);
  render(page);
  expect(screen.queryByText(LINE)).not.toBeInTheDocument();
  expect(screen.getByLabelText('Task')).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Make a backup' })).not.toBeInTheDocument();
  expect(screen.getByText('Only the owner or an admin of this workspace may see and change this.')).toBeInTheDocument();
  expect(screen.getByLabelText('Folders')).toBeDisabled();
  expect(screen.getByText('Only the owner or an admin of this workspace may change this.')).toBeInTheDocument();
});

it('has the machines in the menu only for somebody who can open them', () => {
  allow(['read', 'edit', 'run', 'admin', 'host']);
  render(<Sidebar workspace={null} head={() => null} isSearching={false} />);
  expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Machines' })).not.toBeInTheDocument();
  act(() => allow(['read', 'edit', 'run', 'admin', 'host', 'installation']));
  expect(screen.getByRole('link', { name: 'Machines' })).toBeInTheDocument();
});

it('changes nothing where nobody signs in, and follows a right that is given later', () => {
  allow(['read']);
  render(page);
  act(() => allow());
  expect(screen.queryByText(LINE)).not.toBeInTheDocument();
  expect(screen.getByLabelText('Folders')).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Make a backup' })).toBeEnabled();
});
