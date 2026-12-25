import { DEFAULT_WORKSPACE, workspaceColor, type WorkspaceInfo } from './workspaceSelection';

let known: WorkspaceInfo[] = [
  { name: DEFAULT_WORKSPACE, color: workspaceColor(DEFAULT_WORKSPACE), isDefault: true, roots: [] },
];
const watchers = new Set<() => void>();

/** The workspaces as FLUJO listed them last, for everything in this window that names one. */
export const knownWorkspaces = {
  watch(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => { watchers.delete(watcher); };
  },
  get: (): WorkspaceInfo[] => known,
  set(workspaces: WorkspaceInfo[]): void {
    known = workspaces;
    watchers.forEach((watcher) => watcher());
  },
};
