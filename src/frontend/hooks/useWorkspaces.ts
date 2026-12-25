"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { RequestError } from '@/frontend/utils/request';
import {
  DEFAULT_WORKSPACE,
  WorkspaceInfo,
  getSelectedWorkspace,
  getStoredWorkspacePreference,
  isTabApartFromSharedWorkspace,
  isValidWorkspaceName,
  onWorkspaceChanged,
  readWorkspacePageRequest,
  setSelectedWorkspace,
  workspacePageUrl,
} from '@/frontend/utils/workspaceSelection';

/**
 * Workspace list + current selection for the navbar tabs (#406).
 *
 * The list is authoritative from the server (it enumerates the directories that
 * actually exist), so a persisted selection that no longer has a directory is
 * visibly reset to `default-workspace` instead of silently 404-ing every
 * subsequent request.
 *
 * `selected` is seeded synchronously from the tab-local active workspace (which
 * itself comes from a deep link or persisted preference), so the correct tab is
 * active on the first paint and hydration doesn't flash the default. The list
 * starts as this window knows it, so names do not change under the reader.
 */
export function useWorkspaces(): {
  workspaces: WorkspaceInfo[];
  selected: string;
  select: (workspace: string) => void;
  create: (workspace: string) => Promise<void>;
  edit: (workspace: string, change: { title?: string; roots?: string[] }) => Promise<void>;
  remove: (workspace: string) => Promise<void>;
  /** Reads the list again. */
  refresh: () => Promise<void>;
} {
  const workspaces = useSyncExternalStore(knownWorkspaces.watch, knownWorkspaces.get, knownWorkspaces.get);
  const [selected, setSelected] = useState<string>(() => getSelectedWorkspace());

  const refresh = useCallback(async () => {
    const before = knownWorkspaces.get();
    try {
      const response = await fetch('/api/workspaces');
      if (!response.ok) return;
      const data = (await response.json()) as { workspaces?: WorkspaceInfo[] };
      const valid = Array.isArray(data.workspaces) ? data.workspaces.filter(w => isValidWorkspaceName(w?.name)) : [];
      const isOutdated = knownWorkspaces.get() !== before;
      if (valid.length === 0 || isOutdated) return;
      knownWorkspaces.set(valid);
      // WorkspaceBootstrap handles this before providers mount. Keep a
      // defensive recovery here for an out-of-band deletion after startup.
      const current = getSelectedWorkspace();
      if (valid.some(w => w.name === current)) return;
      // Prefer the workspace the other tabs use, so they see no switch.
      const shared = getStoredWorkspacePreference();
      const next = shared && valid.some(w => w.name === shared) ? shared : DEFAULT_WORKSPACE;
      setSelectedWorkspace(next);
      window.location.assign(workspacePageUrl(next));
    } catch {
      /* keep the list this window knows; navigation must never break on this */
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  // Another tab/component may change the selection; stay in sync.
  useEffect(() => onWorkspaceChanged(setSelected), []);

  const select = useCallback((workspace: string) => {
    if (!isValidWorkspaceName(workspace)) return;
    const current = getSelectedWorkspace();
    const pageRequest = readWorkspacePageRequest();
    if (
      workspace === current
      && (pageRequest.kind === 'none'
        || (pageRequest.kind === 'valid' && pageRequest.workspace === workspace))
    ) {
      // A tab that stayed apart claims its own workspace back for every tab, without a reload.
      if (isTabApartFromSharedWorkspace()) setSelectedWorkspace(workspace);
      return;
    }
    setSelectedWorkspace(workspace);
    setSelected(workspace);
    // Every cached list, store and in-flight query belongs to the PREVIOUS
    // workspace. A full reload is the only way to guarantee not a single stale
    // record survives the switch — cheap, and it happens once per switch.
    if (typeof window !== 'undefined') {
      window.location.assign(workspacePageUrl(workspace));
    }
  }, []);

  const mutate = useCallback(async (
    method: 'POST' | 'PATCH' | 'DELETE',
    body: Record<string, unknown>,
  ): Promise<{ workspace?: WorkspaceInfo; workspaces: WorkspaceInfo[] }> => {
    const before = knownWorkspaces.get();
    const response = await fetch('/api/workspaces', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({})) as {
      error?: string;
      workspace?: WorkspaceInfo;
      workspaces?: WorkspaceInfo[];
    };
    if (!response.ok) {
      throw new RequestError(data.error || 'The workspace could not be updated.', response.status);
    }
    const valid = Array.isArray(data.workspaces)
      ? data.workspaces.filter(item => isValidWorkspaceName(item?.name))
      : [];
    if (valid.length === 0) {
      throw new Error('The server returned an invalid workspace list.');
    }
    const isOutdated = knownWorkspaces.get() !== before;
    if (isOutdated) await refresh();
    else knownWorkspaces.set(valid);
    return { workspace: data.workspace, workspaces: valid };
  }, [refresh]);

  const create = useCallback(async (workspace: string) => {
    const result = await mutate('POST', { name: workspace });
    select(result.workspace?.name ?? workspace);
  }, [mutate, select]);

  const edit = useCallback(async (workspace: string, change: { title?: string; roots?: string[] }) => {
    await mutate('PATCH', { name: workspace, ...change });
  }, [mutate]);

  const remove = useCallback(async (workspace: string) => {
    const wasSelected = getSelectedWorkspace() === workspace;
    await mutate('DELETE', { name: workspace });
    if (wasSelected) select(DEFAULT_WORKSPACE);
  }, [mutate, select]);

  return { workspaces, selected, select, create, edit, remove, refresh };
}
