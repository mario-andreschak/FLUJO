import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { mcpService } from '@/frontend/services/mcp';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { needsRightText, type AppForPeople } from '@/shared/types/mcp/appUse';
import { valueWaitsText } from '@/shared/types/valuePlaces';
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

const openPage = (people: AppForPeople, more: Partial<ReturnType<typeof app>> = {}) =>
  renderPage([app('bash', more)], { address: '/mcp?server=bash', statuses: { bash: { status: 'connected', people } } });

const taken = () => jest.spyOn(mcpService, 'answerForPeople').mockResolvedValue(true);

describe('who may use an app', () => {
  it('is one sentence for somebody who may not, and no switch', async () => {
    openPage({ use: 'nothing' });
    expect(await screen.findByText(/This app reaches every file on the computer it runs on/)).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Let everybody here use it' })).toBeNull();
  });

  it('says it once, in the words of the person, and not in those for an agent', async () => {
    openPage({ use: 'nothing' });
    jest.spyOn(mcpService, 'listServerPrompts').mockResolvedValue({ prompts: [], error: needsRightText('bash') });
    expect(await screen.findByText(/This app reaches every file on the computer it runs on/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'What it can do, one by one' }));
    expect(await screen.findByText('Finds things')).toBeInTheDocument();
    expect(screen.queryByText(/Go on without it/)).toBeNull();
  });

  it('waits for a yes, and nothing about it is broken', async () => {
    const place = { kind: 'app', name: 'bash', address: 'https://other.example/mcp' } as const;
    renderPage([app('bash')], { address: '/mcp?server=bash', statuses: { bash: { status: 'error', message: valueWaitsText('CRM_KEY', place) } } });
    expect(await screen.findAllByText('Waits for a yes')).not.toHaveLength(0);
    expect(screen.getAllByText(/It waits for a yes from somebody who may see keys/)).not.toHaveLength(0);
    expect(screen.queryByText('Does not start')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Let an AI look at it' })).toBeNull();
  });

  it('says which files the file app is for', async () => {
    openPage({ use: 'own-files' });
    expect(await screen.findByText(/for the files of this workspace and of a chat’s project/)).toBeInTheDocument();
  });

  it('says that the whole team can use a program somebody added', async () => {
    openPage({ isForTheTeam: true });
    expect(await screen.findByText('Everybody in the team can use this app.')).toBeInTheDocument();
  });

  it('is opened and taken back by an admin, and the row says so', async () => {
    const answer = taken();
    const { flujo } = openPage({ use: 'all', mayOpen: true });
    const open = await screen.findByRole('switch', { name: 'Let everybody here use it' });
    expect(open).toHaveAccessibleDescription(/They can then read all files on this computer, also those of other people/);
    flujo.statuses = { bash: { status: 'connected', people: { use: 'all', mayOpen: true, isOpen: true } } };
    fireEvent.click(open);
    expect(await screen.findByText('Everybody here can use it')).toBeInTheDocument();
    expect(answer).toHaveBeenLastCalledWith('bash', 'open');
    fireEvent.click(screen.getByRole('switch', { name: 'Let everybody here use it' }));
    await waitFor(() => expect(answer).toHaveBeenLastCalledWith('bash', 'close'));
  });

  it('is asked once on top of the page', async () => {
    const answer = taken();
    const { flujo } = openPage({ use: 'all', mayOpen: true, askedBy: 'Cleo' });
    const question = (await screen.findByText(/Cleo wanted to use “bash” here/)).closest<HTMLElement>('[role="alert"]')!;
    flujo.statuses = { bash: { status: 'connected', people: { use: 'all', mayOpen: true } } };
    fireEvent.click(within(question).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByText(/Cleo wanted to use/)).toBeNull());
    expect(answer).toHaveBeenCalledWith('bash', 'seen');
  });
});

describe('a program outside FLUJO', () => {
  const offer = async () => {
    openPage({}, { exposeAsMcpServer: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Others may use it' }));
    await screen.findByRole('button', { name: 'Copy the address' });
  };

  it('needs nothing but the address where nobody signs in', async () => {
    await offer();
    expect(screen.queryByRole('link', { name: 'Your API tokens' })).toBeNull();
  });

  it('also needs a token where people sign in, and the page leads to them', async () => {
    const before = knownWorkspaces.get();
    await offer();
    act(() => knownWorkspaces.set([{ name: getSelectedWorkspace(), color: '#6656E8', isDefault: false, roots: [], may: ['read', 'edit', 'run'] }]));
    expect(screen.getByText(/the program also needs one of your API tokens/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Your API tokens' })).toHaveAttribute('href', expect.stringContaining('/settings?section=users&open=tokens'));
    act(() => knownWorkspaces.set(before));
  });
});
