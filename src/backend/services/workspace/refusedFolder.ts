import type { RefusedFolder } from '@/shared/types/refusedFolder';
import { getDataDir, getInstallMode } from '@/utils/paths';

const NOT_ALLOWED = new Set(['EACCES', 'EPERM', 'EROFS']);

const wasNotAllowed = (error: unknown): boolean => error instanceof Error
  && (NOT_ALLOWED.has((error as NodeJS.ErrnoException).code ?? '') || wasNotAllowed(error.cause));

/** The data folder, when an error says that this program may not write in it, and what gives it back. */
export function refusedFolder(error: unknown): RefusedFolder | undefined {
  if (!wasNotAllowed(error)) return undefined;
  const folder = getDataDir();
  if (getInstallMode() === 'container') return { folder, command: `docker compose exec --user root flujo chown -R node:node ${folder}` };
  return process.platform === 'win32' ? { folder } : { folder, command: `sudo chown -R "$(id -u):$(id -g)" "${folder}"` };
}
