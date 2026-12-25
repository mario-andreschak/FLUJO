import { SERVER_DIR_PREFIX } from '@/shared/types/mcp';
import { isSafeBranchName } from '@/utils/git/validation';

export interface RepositoryLink {
  /** `https://github.com/<owner>/<name>` */
  url: string;
  owner: string;
  name: string;
  branch?: string;
  /** Where the app stands in a repository that holds several. */
  subfolder: string;
}

const isPlainName = (part: string) => /^[\w.-]+$/.test(part) && !/^\.+$/.test(part);

/** What a link to GitHub leads to. One folder of a repository has the address `/tree/<branch>/<folder>`. */
export function repositoryLink(link: string): RepositoryLink | null {
  try {
    const { hostname, pathname } = new URL(link);
    const [owner = '', repository = '', view, branch, ...folders] = pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const name = repository.replace(/\.git$/i, '');
    if (!/^(www\.)?github\.com$/i.test(hostname) || !isPlainName(owner) || !isPlainName(name)) return null;
    const url = `https://github.com/${owner}/${name}`;
    if (view !== 'tree') return { url, owner, name, subfolder: '' };
    if (!isSafeBranchName(branch) || folders.some(folder => /^\.+$|[/\\]/.test(folder))) return null;
    return { url, owner, name, branch, subfolder: folders.join('/') };
  } catch {
    return null;
  }
}

/** Each branch has a folder of its own, so an app from one never replaces the app from another. */
export const folderForRepository = ({ owner, name, branch }: RepositoryLink): string =>
  `${SERVER_DIR_PREFIX}/${owner}-${name}${branch ? `@${branch.replace(/[^\w.-]/g, '_')}` : ''}`;
