import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import WorkspaceBootstrap from '@/frontend/components/WorkspaceBootstrap';
import WorkspaceMenu from '@/frontend/components/WorkspaceMenu';
import {
  WORKSPACE_STORAGE_KEY,
  __resetWorkspaceSelectionForTests,
  getSelectedWorkspace,
} from '@/frontend/utils/workspaceSelection';

describe('WorkspaceBootstrap deep links', () => {
  it('shows the owner sign-in on unauthorized discovery without retrying or mounting providers', async () => {
    window.history.replaceState({}, '', '/chat?workspace=team-b');
    const fetchMock = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    render(<WorkspaceBootstrap><div>private data mounted</div></WorkspaceBootstrap>);
    expect(await screen.findByRole('heading', { name: 'Owner sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Access code of the owner/)).toBeInTheDocument();
    expect(window.location.pathname).toBe('/chat');
    expect(screen.queryByText('private data mounted')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  beforeEach(() => {
    __resetWorkspaceSelectionForTests();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('shows the name of the workspace from the first picture on', async () => {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'kunden-projekte');
    const answer = { ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'kunden-projekte', title: 'Kunden & Projekte' }] }) };
    const fetchMock = jest.fn().mockResolvedValueOnce(answer).mockReturnValue(new Promise(() => undefined));
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });

    render(<WorkspaceBootstrap><WorkspaceMenu /></WorkspaceBootstrap>);

    expect(await screen.findByRole('button', { name: /^Current workspace/ })).toHaveTextContent('Kunden & Projekte');
  });

  const serverError = { ok: false, status: 500, json: async () => ({}) };

  it('keeps waiting through slow answers and then opens the page (#1427)', async () => {
    jest.useFakeTimers();
    const fetchMock = jest.fn()
      .mockRejectedValueOnce(new Error('aborted'))
      .mockResolvedValueOnce(serverError)
      .mockResolvedValueOnce(serverError)
      .mockResolvedValueOnce(serverError)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'default-workspace' }] }) });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });

    render(<WorkspaceBootstrap><div>opened after a slow start</div></WorkspaceBootstrap>);

    expect(await screen.findByText(/taking longer than usual to answer/)).toBeInTheDocument();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText('opened after a slow start')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('shows the error with Retry only after a minute without an answer (#1427)', async () => {
    jest.useFakeTimers();
    const fetchMock = jest.fn().mockResolvedValue(serverError);
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });

    render(<WorkspaceBootstrap><div>never mounted</div></WorkspaceBootstrap>);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Still trying');

    await act(async () => {
      await jest.advanceTimersByTimeAsync(40_000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('FLUJO did not answer for a minute');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('never mounted')).not.toBeInTheDocument();
  });

  it('says why FLUJO cannot open its folders, and opens by itself once it can', async () => {
    jest.useFakeTimers();
    const problem = { kind: 'permission', folder: '/app/data', command: 'the command that helps', reason: "EACCES: permission denied, mkdir '/app/data/workspaces'" };
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false, status: 503, headers: { get: () => '5' }, json: async () => ({ code: 'WORKSPACE_LAYOUT_UNAVAILABLE', problem }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });

    render(<WorkspaceBootstrap><div>opened</div></WorkspaceBootstrap>);
    await act(async () => { await jest.advanceTimersByTimeAsync(120_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('FLUJO may not write in its data folder /app/data.');
    expect(screen.getByText('the command that helps')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Details'));
    expect(screen.getByRole('alert')).toHaveTextContent(problem.reason);

    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'default-workspace' }] }) });
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText('opened')).toBeInTheDocument();
  });

  it.each([
    ['ONLY_ITS_COMPUTER', 'This FLUJO is only open for the computer it runs on.'],
    ['ADDRESS_NOT_OPEN', 'This FLUJO does not open at this address.'],
  ])('says at once what %s means', async (code, words) => {
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: jest.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ code }) }) });
    render(<WorkspaceBootstrap><div>never mounted</div></WorkspaceBootstrap>);
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
  });

  it('validates and persists a top-level workspace before mounting providers', async () => {
    window.history.replaceState(
      {},
      '',
      '/chat?conversation=conversation-b&workspace=team-b',
    );
    window.localStorage.clear();
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'team-a');

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        workspaces: [
          { name: 'default-workspace' },
          { name: 'team-a' },
          { name: 'team-b' },
        ],
      }),
    })) as unknown as typeof fetch;
    Object.defineProperty(window, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });

    render(
      <WorkspaceBootstrap>
        <div>workspace data provider mounted</div>
      </WorkspaceBootstrap>,
    );

    await waitFor(() => {
      expect(window.localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe('team-b');
    });
    expect(await screen.findByText('workspace data provider mounted')).toBeInTheDocument();
    expect(getSelectedWorkspace()).toBe('team-b');
    expect(window.location.search).toContain('workspace=team-b');
  });

  it.each([
    ['an unknown workspace', '/chat?conversation=c1&workspace=does-not-exist', 'does-not-exist'],
    ['a malformed name', '/chat?workspace=bad%20name!', 'bad name!'],
    ['the parameter twice', '/chat?workspace=team-a&workspace=team-b', null],
  ])('offers the last used workspace when a link names %s (#1557)', async (_case, path, shown) => {
    window.history.replaceState({}, '', path);
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'team-a');
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'default-workspace' }, { name: 'team-a' }] }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    render(<WorkspaceBootstrap><div>never mounted</div></WorkspaceBootstrap>);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('was not found');
    if (shown) expect(alert).toHaveTextContent(`“${shown}”`);
    const open = screen.getByRole('button', { name: 'Open “team-a”' });
    expect(screen.queryByText('never mounted')).not.toBeInTheDocument();
    act(() => { open.click(); });
    expect(window.localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe('team-a');
  });

  it('opens a workspace that a link names twice (#1557)', async () => {
    window.history.replaceState({}, '', '/chat?workspace=team-a&workspace=team-a');
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'default-workspace' }, { name: 'team-a' }] }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });

    render(<WorkspaceBootstrap><div>team-a opened</div></WorkspaceBootstrap>);

    expect(await screen.findByText('team-a opened')).toBeInTheDocument();
    expect(getSelectedWorkspace()).toBe('team-a');
  });

  it('offers the default workspace when the last used one is gone too (#1557)', async () => {
    window.history.replaceState({}, '', '/flows?workspace=deleted-team');
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'deleted-team');
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'team-a' }, { name: 'default-workspace' }] }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });

    render(<WorkspaceBootstrap><div>never mounted</div></WorkspaceBootstrap>);

    expect(await screen.findByRole('button', { name: 'Open “default-workspace”' })).toBeInTheDocument();
  });

  it.each([
    ['a link leads there', '/chat?workspace=garden'],
    ['it was the last one', '/chat'],
  ])('says that a workspace was deleted and opens it once it is back, when %s', async (_, address) => {
    window.history.replaceState({}, '', address);
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'garden');
    let isBack = false;
    const answer = (body: object) => ({ ok: true, status: 200, json: async () => body });
    const fetchMock = jest.fn(async (asked: string, init?: RequestInit) => {
      if (!asked.includes('/api/workspaces/deleted/garden')) {
        return answer({ workspaces: [{ name: 'default-workspace' }, ...(isBack ? [{ name: 'garden', title: 'Garden & house' }] : [])] });
      }
      isBack ||= init?.method === 'POST';
      return answer({ name: 'Garden & house', trashId: 'workspace~garden', keptUntil: Date.now() + 86_400_000 });
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });

    render(<WorkspaceBootstrap><div>garden opened</div></WorkspaceBootstrap>);

    expect(await screen.findByRole('heading', { name: 'The workspace “Garden & house” was deleted.' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open “Main workspace”' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }));
    expect(await screen.findByText('garden opened')).toBeInTheDocument();
    expect(getSelectedWorkspace()).toBe('garden');
  });

  it('uses a validated URL workspace when localStorage is unavailable without reloading', async () => {
    window.history.replaceState({}, '', '/chat?workspace=team-b');
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        workspaces: [
          { name: 'default-workspace' },
          { name: 'team-b' },
        ],
      }),
    })) as unknown as typeof fetch;
    Object.defineProperty(window, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });

    render(
      <WorkspaceBootstrap>
        <div>storage-free workspace mounted</div>
      </WorkspaceBootstrap>,
    );

    expect(await screen.findByText('storage-free workspace mounted')).toBeInTheDocument();
    expect(getSelectedWorkspace()).toBe('team-b');
    expect(window.location.search).toContain('workspace=team-b');
  });

  it('shows migration progress and keeps polling without mounting data providers early', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        headers: { get: () => '0' },
        json: async () => ({ code: 'WORKSPACE_LAYOUT_PREPARING' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ workspaces: [{ name: 'default-workspace' }] }),
      });
    Object.defineProperty(window, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });

    render(
      <WorkspaceBootstrap>
        <div>workspace provider mounted after migration</div>
      </WorkspaceBootstrap>,
    );

    expect(await screen.findByText(/Verifying and migrating workspace data/)).toBeInTheDocument();
    expect(screen.queryByText('workspace provider mounted after migration')).not.toBeInTheDocument();
    expect(await screen.findByText('workspace provider mounted after migration')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('signs a person in at the page they asked for, without a page with a link before it (#574)', async () => {
    window.history.replaceState({}, '', '/flows?workspace=team-b');
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false, status: 401, json: async () => ({ error: 'Sign in to continue.', code: 'ACCOUNT_SIGN_IN_REQUIRED' }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    render(<WorkspaceBootstrap><div>private data mounted</div></WorkspaceBootstrap>);
    expect(await screen.findByRole('heading', { name: 'Sign in to FLUJO' })).toBeInTheDocument();
    expect(screen.queryByText('private data mounted')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    let isSignedIn = false;
    let answerSignIn!: () => void;
    const signedIn = new Promise<void>((done) => { answerSignIn = done; });
    fetchMock.mockImplementation(async (address: RequestInfo | URL) => {
      if (String(address).includes('/api/accounts/session')) {
        await signedIn;
        isSignedIn = true;
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return isSignedIn ? { ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'team-b' }] }) } : { ok: false, status: 401, json: async () => ({}) };
    });
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'ada' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a long enough test password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('button', { name: /Signing in/ })).toBeDisabled();
    answerSignIn();
    expect(await screen.findByText('private data mounted')).toBeInTheDocument();
    expect(window.location.pathname + window.location.search).toBe('/flows?workspace=team-b');
  });

  it('says that the list of people is missing instead of waiting a minute', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false, status: 503, headers: { get: () => '30' },
      json: async () => ({ code: 'ACCOUNTS_DAMAGED', problem: 'missing', installMode: 'container' }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    render(<WorkspaceBootstrap><div>never mounted</div></WorkspaceBootstrap>);
    expect(await screen.findByRole('heading', { name: 'The list of people of this FLUJO is missing' })).toBeInTheDocument();
    expect(screen.queryByText('never mounted')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/workspaces'))).toHaveLength(1);
  });

  it.each([
    ['SIGN_IN_NOT_SET_UP', 'container', 'no sign-in is set up', 'docker compose exec flujo node scripts/accounts-cli.mjs init <name>'],
    ['SIGN_IN_NOT_SET_UP', 'npm', 'no sign-in is set up', 'npx flujo-ai users init <name>'],
    ['OWNER_AUTH_UNAVAILABLE', 'git', 'Nobody can sign in', 'npm run users -- init <name>'],
    ['OWNER_AUTH_UNAVAILABLE', undefined, 'Nobody can sign in', 'npx flujo-ai users init <name>'],
  ])('says what to do when nobody can sign in (%s, %s), and that FLUJO opens on its computer only', async (code, installMode, words, command) => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({ code, installMode }) });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    render(<WorkspaceBootstrap isHeldBack><div>never mounted</div></WorkspaceBootstrap>);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(words);
    expect(alert).toHaveTextContent(command);
    expect(alert).toHaveTextContent('Until then, only the computer FLUJO runs on can open it.');
  });

  it('switches to the first listed workspace when this person does not have the default one (#574)', async () => {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'someone-elses');
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'ada-private' }, { name: 'team-b' }] }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<WorkspaceBootstrap><div>never mounted before the reload</div></WorkspaceBootstrap>);
    await waitFor(() => expect(window.localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe('ada-private'));
    expect(screen.queryByText('never mounted before the reload')).not.toBeInTheDocument();
  });

  it('tells a person without any workspace to ask an admin instead of reloading forever (#574)', async () => {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'default-workspace');
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ workspaces: [] }) });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    render(<WorkspaceBootstrap><div>never mounted</div></WorkspaceBootstrap>);
    expect(await screen.findByRole('alert')).toHaveTextContent('There is no workspace you can open at the moment.An admin or the owner of a team can let you in.');
    expect(window.localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe('default-workspace');
    expect(screen.queryByText('never mounted')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([address]) => String(address).includes('/api/workspaces'))).toHaveLength(1);
  });
});
