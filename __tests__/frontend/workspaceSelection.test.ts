import {
  DEFAULT_WORKSPACE,
  WORKSPACE_CHANGED_EVENT,
  WORKSPACE_STORAGE_KEY,
  getSelectedWorkspace,
  onWorkspaceChanged,
  setSelectedWorkspace,
  workspaceLinkRecoveryUrl,
} from '@/frontend/utils/workspaceSelection';

describe('workspace frontend selection (#406)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('falls back to default for missing or malformed persisted selections', () => {
    expect(getSelectedWorkspace()).toBe(DEFAULT_WORKSPACE);

    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, '../escape');
    expect(getSelectedWorkspace()).toBe(DEFAULT_WORKSPACE);
  });

  it('persists a valid selection and notifies subscribers', () => {
    const listener = jest.fn();
    const unsubscribe = onWorkspaceChanged(listener);

    setSelectedWorkspace('team-alpha');

    expect(window.localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe('team-alpha');
    expect(listener).toHaveBeenCalledWith('team-alpha');

    unsubscribe();
    window.dispatchEvent(
      new CustomEvent(WORKSPACE_CHANGED_EVENT, { detail: { workspace: 'other' } }),
    );
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('recovering from a link to a missing workspace (#1557)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('drops the parameter, keeping the rest of the link, once the browser remembers the choice', () => {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'team-a');
    expect(workspaceLinkRecoveryUrl('team-a', 'http://localhost/chat?conversation=c1&workspace=gone&workspace=x#end'))
      .toBe('http://localhost/chat?conversation=c1#end');
  });

  it('names the workspace in the link when the browser cannot remember it', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    try {
      expect(workspaceLinkRecoveryUrl('team-a', 'http://localhost/flows?workspace=gone'))
        .toBe('http://localhost/flows?workspace=team-a');
    } finally {
      jest.restoreAllMocks();
    }
  });
});
