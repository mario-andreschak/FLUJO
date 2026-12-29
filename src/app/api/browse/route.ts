import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { NextRequest } from 'next/server';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/browse/route');

/**
 * GET /api/browse?path=<absolute path>
 *
 * List a directory of the BACKEND filesystem, for the folder-picker dialogs.
 * The frontend may run in a browser on a different machine than the FLUJO
 * backend, and paths stored in configs (file-watch triggers, MCP server args,
 * workspace folders) are used by the BACKEND — so pickers must browse here,
 * not via the browser's local file dialogs.
 *
 * Without `path` the user's home directory is served. The response includes
 * the available drives on Windows so the picker can jump between them.
 *
 * What a person looks for comes first: in the home directory Documents, Desktop
 * and Downloads, everywhere folders before files, and what is hidden after the others.
 * What Windows and macOS keep for themselves is not listed.
 */

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

interface BrowseEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

const OF_THE_SYSTEM = /^(ntuser\..*|desktop\.ini|thumbs\.db|\.ds_store|\$recycle\.bin|system volume information)$/i;
/** A link can lead to a computer that does not answer. Opening such a folder says so. */
const LINK_ANSWERS_MS = 1000;

/** Whether a link leads to a folder. Nothing: Windows keeps it for old programs and lets nobody in. */
async function leadsToFolder(link: string): Promise<boolean | undefined> {
  const opened = fs.opendir(link).then(folder => folder.close()).then(() => true, ({ code }: NodeJS.ErrnoException) =>
    code === 'EPERM' || code === 'EACCES' ? undefined : false);
  return Promise.race([opened, sleep(LINK_ANSWERS_MS, true, { ref: false })]);
}

async function listWindowsDrives(): Promise<string[]> {
  const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
  const checks = await Promise.allSettled(
    letters.map(async letter => {
      await fs.stat(`${letter}:\\`);
      return `${letter}:\\`;
    })
  );
  return checks
    .filter((c): c is PromiseFulfilledResult<string> => c.status === 'fulfilled')
    .map(c => c.value);
}

/** Linux writes down what these are called in the language of the person. */
async function foldersOfPerson(home: string): Promise<string[]> {
  const names = await fs.readFile(path.join(home, '.config', 'user-dirs.dirs'), 'utf8').catch(() => '');
  return [['DOCUMENTS', 'Documents'], ['DESKTOP', 'Desktop'], ['DOWNLOAD', 'Downloads']]
    .map(([kind, usual]) => new RegExp(`^XDG_${kind}_DIR="\\$HOME/([^"]+)"`, 'm').exec(names)?.[1] ?? usual);
}

async function GET_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  try {
    const requested = (new URL(request.url).searchParams.get('path') ?? '').trim();
    const target = requested ? path.resolve(getWorkspaceDataDir(), requested) : os.homedir();

    let dirents;
    try {
      dirents = await fs.readdir(target, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const message =
        code === 'ENOENT'
          ? 'This folder does not exist'
          : code === 'ENOTDIR'
            ? 'This path is not a folder'
            : code === 'EACCES' || code === 'EPERM'
              ? 'Access to this folder was denied'
              : 'Could not read this folder';
      return json({ error: message }, 400);
    }

    const home = os.homedir();
    const first = target === home ? await foldersOfPerson(home) : [];
    const rank = ({ name, isDirectory }: BrowseEntry) => {
      const isHidden = name.startsWith('.');
      if (!isDirectory) return first.length + (isHidden ? 3 : 2);
      if (isHidden) return first.length + 1;
      return first.includes(name) ? first.indexOf(name) : first.length;
    };
    const found = await Promise.all(dirents.filter(({ name }) => !OF_THE_SYSTEM.test(name)).map(async (dirent) => {
      const place = path.join(target, dirent.name);
      return { name: dirent.name, path: place, isDirectory: dirent.isSymbolicLink() ? await leadsToFolder(place) : dirent.isDirectory() };
    }));
    const entries = found
      .filter((entry): entry is BrowseEntry => entry.isDirectory !== undefined)
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

    const parentPath = path.dirname(target);
    return json({
      path: target,
      // At a filesystem top (posix "/", Windows drive root) dirname returns
      // the path itself — report no parent instead of a self-loop.
      parent: parentPath === target ? null : parentPath,
      home,
      sep: path.sep,
      drives: process.platform === 'win32' ? await listWindowsDrives() : [],
      entries,
    });
  } catch (error) {
    log.error('Error handling GET request', error);
    return json({ error: 'Internal server error' }, 500);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
