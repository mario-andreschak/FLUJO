import type { ProjectGitInfo, ProjectInfo } from '@/frontend/hooks/useProjects';
import type { ChatSetup } from '@/shared/types/chatPage';

export type Folder = NonNullable<ChatSetup['folder']>;

const isOnWindows = (path: string) => /^(?:[a-z]:|\\\\)/i.test(path);

/** Only Windows takes "Site" and "site" for the same folder. */
const plain = (path: string) => isOnWindows(path)
  ? path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  : path.replace(/\/+$/, '');

export const isSamePath = (left: string, right: string): boolean => plain(left) === plain(right);

const folderOn = (path: string, name: string, branch: string | null | undefined): Folder =>
  ({ path, name, ...(branch ? { branch } : {}) });

export const folderOf = ({ path, name, git }: ProjectInfo): Folder => folderOn(path, name, git?.branch);

/** A project has one folder and may have separate copies of it. */
export const folderAt = (project: ProjectInfo, { main, path, branch }: ProjectGitInfo['worktrees'][number]): Folder =>
  folderOn(main ? project.path : path, project.name, branch);

/** The project whose folder this is, or the one it is a separate copy of. */
export const projectOf = (projects: readonly ProjectInfo[], path: string): ProjectInfo | undefined =>
  projects.find(project => isSamePath(project.path, path))
  ?? projects.find(({ git }) => git?.worktrees.some(copy => isSamePath(copy.path, path)));
