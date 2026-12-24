"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useResetOnChange } from './useResetOnChange';
import { useInterval } from './timing';

/** Git state of a project folder, as reported by `/api/projects`. */
export interface ProjectGitInfo {
  repoRoot: string;
  branch: string | null;
  head: string | null;
  changes: number;
  upstream: string | null;
  ahead: number;
  behind: number;
  branches: string[];
  remoteBranches: string[];
  /** `managed` worktrees are the ones FLUJO created, beside the repository. */
  worktrees: { path: string; branch: string | null; head: string | null; main: boolean; managed: boolean }[];
}

export interface ProjectInfo {
  path: string;
  name: string;
  git: ProjectGitInfo | null;
  /** The folder has Git, but it could not be read this time. */
  gitFailed?: true;
}

export interface ChatProjectInfo {
  project: string;
  /** The folder the chat's agents work in: the project or one of its worktrees. */
  path: string;
  /** False while the chat still follows the workspace's active project. */
  pinned: boolean;
  git: ProjectGitInfo | null;
  /** The folder cannot be found: deleted, renamed or on a drive that is not connected. */
  missing?: boolean;
  /** False when folder restrictions keep the agents out of this folder. */
  agentsCanWork?: boolean;
}

export interface ProjectsState {
  projects: ProjectInfo[];
  activeProject: string | null;
  chat: ChatProjectInfo | null;
}

export type ProjectAction =
  | 'add'
  | 'remove'
  | 'activate'
  | 'bindChat'
  | 'switchBranch'
  | 'createBranch'
  | 'addWorktree'
  | 'removeWorktree';

/** Branch/dirty state changes outside FLUJO too (terminals, editors). */
const REFRESH_INTERVAL_MS = 15_000;
const CHANGED_EVENT = 'flujo:projects-changed';

function projectsUrl(conversationId?: string | null): string {
  return conversationId
    ? `/api/projects?conversationId=${encodeURIComponent(conversationId)}`
    : '/api/projects';
}

/** Last path segment of a folder, for compact labels. */
export function folderName(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? folder;
}

/** Remote branch names as Git's `switch` accepts them (`origin/x` → `x`). */
export function switchableBranches(git: ProjectGitInfo | null): string[] {
  if (!git) return [];
  const names = new Set(git.branches);
  for (const remote of git.remoteBranches) names.add(remote.slice(remote.indexOf('/') + 1));
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** Goes up each time a project, or the folder of a chat, was changed in this window. */
export function useProjectChanges(): number {
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const onChanged = () => setChanges((count) => count + 1);
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CHANGED_EVENT, onChanged);
  }, []);
  return changes;
}

/**
 * Projects of the selected workspace, plus the folder of one chat.
 *
 * Every instance refetches when any instance changes something, so the sidebar
 * and the chat input chip never disagree, and polls while the page is visible
 * because the branch can also change from a terminal.
 */
async function readProjects(conversationId: string | null | undefined) {
  const response = await fetch(projectsUrl(conversationId));
  const data = await response.json().catch(() => ({})) as ProjectsState & { error?: string };
  return { response, data };
}

export function useProjects(conversationId?: string | null): {
  state: ProjectsState | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  act: (action: ProjectAction, body?: Record<string, unknown>) => Promise<ProjectsState>;
} {
  const [state, setState] = useState<ProjectsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const conversationRef = useLatest(conversationId);
  // Identifies this instance's change events: it already holds the answer.
  const instanceRef = useRef({});

  const refresh = useCallback(() => {
    const requested = conversationRef.current;
    return readProjects(requested)
      .then(({ response, data }) => {
        if (requested !== conversationRef.current) return;
        if (!response.ok) {
          setError(data.error || 'Projects are unavailable.');
          return;
        }
        setState({ projects: data.projects ?? [], activeProject: data.activeProject ?? null, chat: data.chat ?? null });
        setError(null);
      })
      .catch(() => { /* transient: keep the last known state */ })
      .finally(() => {
        if (requested === conversationRef.current) setLoading(false);
      });
  }, [conversationRef]);

  // Another conversation shows the loading state until its projects arrive.
  useResetOnChange(conversationId, () => setLoading(true));
  useEffect(() => {
    void refresh();
  }, [conversationId, refresh]);

  useInterval(() => {
    if (document.visibilityState === 'visible') void refresh();
  }, REFRESH_INTERVAL_MS);

  useEffect(() => {
    const onChanged = (event: Event) => {
      // The instance that made the change already applied the server's answer.
      if ((event as CustomEvent).detail === instanceRef.current) return;
      void refresh();
    };
    const onFocus = () => { void refresh(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener(CHANGED_EVENT, onChanged);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener(CHANGED_EVENT, onChanged);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const act = useCallback(async (action: ProjectAction, body: Record<string, unknown> = {}) => {
    const response = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, conversationId: conversationRef.current ?? undefined, ...body }),
    });
    const data = await response.json().catch(() => ({})) as ProjectsState & { error?: string };
    if (!response.ok) throw new Error(data.error || 'The project could not be updated.');
    const next = { projects: data.projects ?? [], activeProject: data.activeProject ?? null, chat: data.chat ?? null };
    setState(next);
    window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: instanceRef.current }));
    return next;
  }, []);

  return { state, loading, error, refresh, act };
}
