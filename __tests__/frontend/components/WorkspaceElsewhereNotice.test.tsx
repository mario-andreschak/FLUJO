import React from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import AccessEnded from '@/frontend/access/AccessEnded';
import { startAccessWatch } from '@/frontend/access/accessWatch';
import WorkspaceBootstrap from '@/frontend/components/WorkspaceBootstrap';
import WorkspaceElsewhereNotice from '@/frontend/components/WorkspaceElsewhereNotice';
import { useWorkspaces } from '@/frontend/hooks/useWorkspaces';
import {
  TAB_WORKSPACE_STORAGE_KEY,
  WORKSPACE_STORAGE_KEY,
  __resetWorkspaceSelectionForTests,
  bindPhoneHostRequests,
  getSelectedWorkspace,
  initializeWorkspaceSelection,
  setSelectedWorkspace,
} from '@/frontend/utils/workspaceSelection';

/** What the browser does in this tab when another tab stores a new choice. */
function otherTabSwitchesTo(workspace: string): void {
  const oldValue = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, workspace);
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', {
      key: WORKSPACE_STORAGE_KEY,
      oldValue,
      newValue: workspace,
      storageArea: window.localStorage,
    }));
  });
}

function TabOnTeamA() {
  return (
    <>
      <textarea aria-label="Message" defaultValue="" />
      <WorkspaceElsewhereNotice />
    </>
  );
}

describe('another tab switching workspace (#1552)', () => {
  let navigationAttempts: unknown[][];

  beforeEach(() => {
    __resetWorkspaceSelectionForTests();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/chat');
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'team-a');
    navigationAttempts = [];
    jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes('navigation')) navigationAttempts.push(args);
    });
    initializeWorkspaceSelection();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps this tab and what was typed in it, and asks instead of reloading', async () => {
    const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({}) })) as unknown as typeof fetch;
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    __resetWorkspaceSelectionForTests();
    initializeWorkspaceSelection();
    render(<TabOnTeamA />);
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'half-written message' } });

    otherTabSwitchesTo('team-b');

    expect(await screen.findByText('This tab is still on workspace “team-a”. Another tab switched to “team-b”.')).toBeInTheDocument();
    expect(screen.getByLabelText('Message')).toHaveValue('half-written message');
    expect(navigationAttempts).toEqual([]);
    await window.fetch('/api/model');
    expect(fetchMock).toHaveBeenCalledWith('http://localhost/api/model?workspace=team-a', undefined);
  });

  it('stays on its own workspace after "Stay here", also when this tab reloads', async () => {
    render(<TabOnTeamA />);
    otherTabSwitchesTo('team-b');

    fireEvent.click(await screen.findByRole('button', { name: 'Stay here' }));

    expect(screen.queryByText(/This tab is still on workspace/)).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem(TAB_WORKSPACE_STORAGE_KEY)).toBe('team-a');
    __resetWorkspaceSelectionForTests();
    initializeWorkspaceSelection();
    expect(getSelectedWorkspace()).toBe('team-a');
  });

  it('drops the question when the other tab switches back to this workspace', async () => {
    render(<TabOnTeamA />);
    otherTabSwitchesTo('team-b');
    expect(await screen.findByRole('button', { name: 'Switch this tab' })).toBeInTheDocument();

    otherTabSwitchesTo('team-a');

    expect(screen.queryByRole('button', { name: 'Switch this tab' })).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem(TAB_WORKSPACE_STORAGE_KEY)).toBeNull();
  });

  it('follows the other tab when asked to', async () => {
    render(<TabOnTeamA />);
    otherTabSwitchesTo('team-b');

    fireEvent.click(await screen.findByRole('button', { name: 'Switch this tab' }));

    expect(window.sessionStorage.getItem(TAB_WORKSPACE_STORAGE_KEY)).toBeNull();
    expect(navigationAttempts).toHaveLength(1);
  });

  it('does not announce a switch to other tabs when a tab that stayed reloads its own link', async () => {
    otherTabSwitchesTo('team-b');
    __resetWorkspaceSelectionForTests();
    window.history.replaceState({}, '', '/chat?workspace=team-a');
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'team-a' }, { name: 'team-b' }] }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });

    render(<WorkspaceBootstrap><div>team-a page</div></WorkspaceBootstrap>);

    expect(await screen.findByText('team-a page')).toBeInTheDocument();
    expect(window.localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe('team-b');
    expect(window.sessionStorage.getItem(TAB_WORKSPACE_STORAGE_KEY)).toBe('team-a');
  });

  it('lets a tab that stayed make its own workspace the choice for every tab again', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'team-a', color: '#000', isDefault: false, roots: [] }, { name: 'team-b', color: '#111', isDefault: false, roots: [] }] }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    otherTabSwitchesTo('team-b');
    const { result } = renderHook(() => useWorkspaces());

    act(() => { result.current.select('team-a'); });

    expect(window.localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe('team-a');
    expect(window.sessionStorage.getItem(TAB_WORKSPACE_STORAGE_KEY)).toBeNull();
    expect(navigationAttempts).toEqual([]);
  });

  it('tells a tab whose workspace is gone, and leads to the one the other tabs use', async () => {
    otherTabSwitchesTo('team-b');
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ workspaces: [{ name: 'default-workspace', color: '#000', isDefault: true, roots: [] }, { name: 'team-b', color: '#111', isDefault: false, roots: [] }] }),
    });
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });

    startAccessWatch(undefined);
    render(<AccessEnded />);
    const { result } = renderHook(() => useWorkspaces());
    await act(() => result.current.refresh());

    expect(await screen.findByRole('heading', { name: 'You can no longer open team-a.' })).toBeInTheDocument();
    expect(navigationAttempts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'To my workspace' }));
    expect(window.localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe('team-b');
    expect(navigationAttempts).toHaveLength(1);
  });

  it('keeps a workspace that was made while an older list was still on its way', async () => {
    const listOf = (...names: string[]) => ({
      ok: true, status: 200, json: async () => ({ workspaces: names.map(name => ({ name, color: '#000', isDefault: false, roots: [] })) }),
    });
    let answer: (list: ReturnType<typeof listOf>) => void = () => undefined;
    const fetchMock = jest.fn()
      .mockReturnValueOnce(new Promise(resolve => { answer = resolve; }))
      .mockResolvedValue(listOf('team-a', 'team-c'));
    Object.defineProperty(window, 'fetch', { configurable: true, writable: true, value: fetchMock });
    const { result } = renderHook(() => useWorkspaces());
    act(() => { void result.current.refresh(); });

    await act(() => result.current.create('team-c'));
    await act(async () => { answer(listOf('team-a')); });

    expect(result.current.workspaces.map(({ name }) => name)).toEqual(['team-a', 'team-c']);
    expect(window.localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe('team-c');
  });

  it('leaves the phone view alone; it follows its own admitted workspace', () => {
    bindPhoneHostRequests();
    render(<TabOnTeamA />);

    otherTabSwitchesTo('team-b');

    expect(screen.queryByText(/This tab is still on workspace/)).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem(TAB_WORKSPACE_STORAGE_KEY)).toBeNull();
  });

  it('forgets the stay-put choice once this tab picks a workspace itself', () => {
    otherTabSwitchesTo('team-b');
    expect(window.sessionStorage.getItem(TAB_WORKSPACE_STORAGE_KEY)).toBe('team-a');

    setSelectedWorkspace('team-c');

    expect(window.sessionStorage.getItem(TAB_WORKSPACE_STORAGE_KEY)).toBeNull();
  });
});
