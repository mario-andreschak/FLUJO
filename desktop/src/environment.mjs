// What the desktop app tells the FLUJO it starts: where its data is, and which programs it can find.
import { execFile } from 'node:child_process';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const MARK = '__FLUJO_PATH__';

/**
 * An app opened from the Dock or a launcher does not get the PATH of the person's terminal, so tools such as git, uv or
 * claude would be missing. Ask their login shell for it.
 */
export function loginShellPath({ shell = process.env.SHELL, platform = process.platform, run = execFile } = {}) {
  if (platform === 'win32' || !shell) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = run(shell, ['-ilc', `printf '%s%s%s' '${MARK}' "$PATH" '${MARK}'`], { timeout: 5_000, encoding: 'utf8' }, (error, stdout) => {
      const found = String(stdout ?? '').split(MARK)[1];
      resolve(found || null);
    });
    child?.stdin?.end();
  });
}

const APP_IMAGE_LISTS = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'PERLLIB', 'GSETTINGS_SCHEMA_DIR', 'QT_PLUGIN_PATH'];

/** An AppImage points programs at its own unpacked libraries. FLUJO's tool servers must use the system's. */
function withoutAppImage(environment) {
  const root = environment.APPDIR;
  if (!root) return environment;
  const clean = { ...environment };
  for (const name of APP_IMAGE_LISTS) {
    if (!clean[name]) continue;
    const kept = clean[name].split(':').filter((entry) => entry && !entry.startsWith(root));
    if (kept.length) clean[name] = kept.join(':');
    else delete clean[name];
  }
  for (const name of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) delete clean[name];
  return clean;
}

export function serverEnvironment({ base = process.env, nodeDirectory, shellPath = null, data = {}, platform = process.platform }) {
  const clean = withoutAppImage(base);
  const own = Object.fromEntries(Object.entries(clean).filter(([name]) => name.toLowerCase() !== 'path' && !/^(ELECTRON_\w+|CHROME_CRASHPAD_PIPE_NAME)$/.test(name)));
  const inherited = Object.entries(clean).find(([name]) => name.toLowerCase() === 'path')?.[1] ?? '';
  const delimiter = platform === 'win32' ? ';' : ':';
  const folders = [nodeDirectory, ...(shellPath ?? '').split(delimiter), ...inherited.split(delimiter)].filter(Boolean);
  return { ...own, ...data, PATH: [...new Set(folders)].join(delimiter), FLUJO_DESKTOP: '1' };
}

const CHOSEN_BY_HAND = ['FLUJO_DATA_DIR', 'FLUJO_DEFAULT_DATA_DIR', 'FLUJO_BOOTSTRAP_DIR'];

/** A setup of FLUJO noted where it installed FLUJO, and that note cannot be read. */
export class UnreadableNoteError extends Error {
  constructor(file, cause) {
    super(`${file} cannot be read: ${cause.message}`, { cause });
    this.file = file;
  }
}

/** Where the setups note the folder they installed FLUJO into, and the folder they offer for it. */
function setupPlaces({ LOCALAPPDATA: local, HOME: home }, platform) {
  if (platform === 'win32') return local && { note: path.join(local, 'FLUJO-cli', 'install-manifest.json'), offered: path.join(local, 'FLUJO') };
  return home && { note: path.join(home, '.local', 'share', 'flujo-cli', 'install-manifest.json'), offered: path.join(home, 'FLUJO') };
}

/** The agent FLUJO brings along, see DEFAULT_FLUJO_AGENT_ID in src/shared/flujoAgent.ts. */
const SUPPLIED_AGENT = 'default-agent-flujo.json';

/**
 * Whether FLUJO in this folder already has something of the person: a chat, an agent, an AI, or another place they chose for
 * their data. Only opening FLUJO leaves nothing of it. What cannot be looked at counts as theirs.
 */
async function holdsSomething(folder) {
  const unlessMissing = (asked, instead) => asked.catch((error) => { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return instead; throw error; });
  const text = (...file) => unlessMissing(readFile(path.join(folder, ...file), 'utf8'), '');
  const names = async (...place) => (await unlessMissing(readdir(path.join(folder, ...place)), [])).filter((name) => !name.startsWith('.'));
  try {
    if ((await unlessMissing(lstat(path.join(folder, 'workspaces')), null))?.isSymbolicLink()) return true;
    if (/^FLUJO_DATA_DIR=./m.test(await text('.env.local'))) return true;
    for (const workspace of await names('workspaces')) {
      const db = ['workspaces', workspace, 'db'];
      const [chats, agents, ais] = await Promise.all([names(...db, 'conversations'), names(...db, 'flows'), text(...db, 'models.json')]);
      if (chats.length || agents.some((agent) => agent !== SUPPLIED_AGENT) || ais.includes('{')) return true;
    }
    return false;
  } catch { return true; }
}

/**
 * The FLUJO that flujo-setup.exe or scripts/install.sh installed on this computer, or null. The app uses its data folder, so
 * someone who already has FLUJO finds their chats and keys in the app. Everyone else gets ~/.flujo, as with npx, and so does
 * who already has something of their own there on a Mac or Linux.
 *
 * @param {{ known?: string | null, environment?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, read?: typeof readFile }} [options]
 * `known`: the folder the person chose when the note could not be read
 */
export async function installedFlujo({ known, environment = process.env, platform = process.platform, read = readFile } = {}) {
  const places = setupPlaces(environment, platform);
  if (!places || CHOSEN_BY_HAND.some((name) => environment[name])) return null;
  if (platform !== 'win32' && await holdsSomething(path.join(environment.HOME, '.flujo'))) return null;
  const json = async (file) => JSON.parse((await read(file, 'utf8')).replace(/^\uFEFF/, ''));
  try {
    const { installDir } = await json(places.note);
    if (typeof installDir !== 'string' || !path.isAbsolute(installDir)) throw new Error('it names no folder');
    return await flujoIn(installDir, json);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    const found = (known && await flujoIn(known, json)) || await flujoIn(places.offered, json);
    if (!found) throw new UnreadableNoteError(places.note, error);
    return found;
  }
}

async function flujoIn(directory, json) {
  const { use: chosen } = await json(path.join(directory, 'versions', 'start.json')).catch(() => ({}));
  for (const manifest of [path.join(directory, 'app', 'node_modules', 'flujo-ai', 'package.json'), path.join(directory, 'package.json')]) {
    try {
      const { name, version: installed } = await json(manifest);
      const version = chosen && isNewer(chosen.version, installed) ? chosen.version : installed;
      if (name === 'flujo-ai') return { directory, version, data: { FLUJO_BOOTSTRAP_DIR: directory, FLUJO_DEFAULT_DATA_DIR: directory } };
    } catch { /* The other layout, or an install that was removed by hand. */ }
  }
  return null;
}

/** Whether release `a` is newer than `b`; both are x.y.z. */
export function isNewer(a, b) {
  const [left, right] = [a, b].map((version) => String(version).split('.').map(Number));
  const index = left.findIndex((part, position) => part !== right[position]);
  return index >= 0 && left[index] > right[index];
}
