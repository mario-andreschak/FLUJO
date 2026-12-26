import { execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { promisify } from 'node:util';
import { portProblem } from '../../../bin/launcher-port.mjs';
import { SAVED_BEGIN as MANAGED_START, SAVED_END as MANAGED_END, savedValues } from '../../../bin/start-values.mjs';
import { getSandboxPort } from '@/backend/mcpApps/sandboxServer';
import { EXPOSURE_MODE_ENV, getExposureMode } from '@/utils/http/exposureMode';
import { getAppDir, getInstallMode } from '@/utils/paths';
import { theStart } from './theStart';
import {
  isLiveAddressName,
  isSetByAdministrator,
  LIVE_ADDRESS_NAMES,
  problemWith,
  RUNTIME_ENVIRONMENT_DEFINITIONS,
  RUNTIME_ENVIRONMENT_NAMES,
  type ValueProblem,
} from '@/shared/runtimeEnvironment';

const MAX_VALUE_LENGTH = 16 * 1024;
const MAX_FILE_LENGTH = 256 * 1024;

export function runtimeEnvironmentFile(): string {
  const launcherRoot = process.env.FLUJO_RUNTIME_ENV_DIR?.trim();
  if (launcherRoot) return path.join(path.resolve(launcherRoot), '.env.local');
  const mode = getInstallMode();
  // Keep the bootstrap file stable even when it changes FLUJO_DATA_DIR itself.
  // npm packages are read-only and Docker has a dedicated writable volume.
  const root = mode === 'npm' || mode === 'desktop'
    ? path.join(os.homedir(), '.flujo')
    : mode === 'container'
      ? '/app/data'
      : getAppDir();
  return path.join(root, '.env.local');
}

/**
 * JSON keeps the Unicode line and paragraph separators as raw characters, and
 * dotenv readers treat them as line breaks. Escape them so a value stays on
 * its own line; JSON.parse in the reader turns the escapes back.
 */
function dotenvValue(value: string): string {
  return JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

const parseManagedBlock = (contents: string, names = RUNTIME_ENVIRONMENT_NAMES): Record<string, string> =>
  Object.fromEntries(Object.entries(savedValues(contents)).filter(([name]) => names.has(name)));

export async function readRuntimeEnvironmentFile(names?: ReadonlySet<string>): Promise<{
  path: string;
  configured: Record<string, string>;
}> {
  const file = runtimeEnvironmentFile();
  try {
    return { path: file, configured: parseManagedBlock(await fs.readFile(file, 'utf8'), names) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path: file, configured: {} };
    throw error;
  }
}

export async function writeRuntimeEnvironmentFile(values: Record<string, unknown>): Promise<void> {
  const normalized: Record<string, string> = {};
  for (const [name, rawValue] of Object.entries(values)) {
    if (!RUNTIME_ENVIRONMENT_NAMES.has(name)) throw new Error(`Unsupported environment variable: ${name}`);
    if (typeof rawValue !== 'string') throw new Error(`${name} must be a string`);
    if (rawValue.length > MAX_VALUE_LENGTH) throw new Error(`${name} exceeds ${MAX_VALUE_LENGTH} characters`);
    if (rawValue.length > 0) normalized[name] = rawValue;
  }

  const file = runtimeEnvironmentFile();
  let existing = '';
  try {
    existing = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const managedPattern = new RegExp(
    `${MANAGED_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${MANAGED_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n?`,
    'g',
  );
  const unmanaged = existing.replace(managedPattern, '').trimEnd();
  const lines = RUNTIME_ENVIRONMENT_DEFINITIONS
    .map(({ name }) => name)
    .filter((name) => normalized[name] !== undefined)
    .map((name) => `${name}=${dotenvValue(normalized[name])}`);
  const managed = lines.length ? `${MANAGED_START}\n${lines.join('\n')}\n${MANAGED_END}\n` : '';
  const next = `${unmanaged}${unmanaged && managed ? '\n\n' : ''}${managed}`;
  if (next.length > MAX_FILE_LENGTH) throw new Error('The resulting .env.local file is too large');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, next, { encoding: 'utf8', mode: 0o600 });

  const previous = parseManagedBlock(existing);
  process.env[EXPOSURE_MODE_ENV] ||= getExposureMode();
  for (const name of LIVE_ADDRESS_NAMES) {
    if (isSetByAdministrator(name, process.env, previous)) continue;
    if (normalized[name]) process.env[name] = normalized[name];
    else delete process.env[name];
  }
}

const isPort = (name: string) => name === 'FLUJO_PORT' || name === 'FLUJO_MCP_APP_SANDBOX_PORT';
const isFile = (name: string) => ['FLUJO_EXTRA_CA_CERTS', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'].includes(name);

/** Why FLUJO could not start or work with a value, also what only this computer can tell. What it works with now is fine. */
export async function problemHere(name: string, value: string): Promise<ValueProblem | undefined> {
  const text = value.trim();
  if (!text || text === process.env[name]?.trim()) return undefined;
  const problem = problemWith(name, text, process.platform === 'win32');
  if (problem) return problem;
  if (isPort(name)) return text === (name === 'FLUJO_PORT' ? theStart().port : String(getSandboxPort())) ? undefined : portProblem(text);
  if (isFile(name)) return (await fs.stat(text).catch(() => undefined))?.isFile() ? undefined : 'file';
  if (name !== 'NODE_OPTIONS') return undefined;
  return promisify(execFile)(process.execPath, ['-e', '0'], { env: { ...process.env, NODE_OPTIONS: text }, windowsHide: true })
    .then(() => undefined, () => 'nodeOptions');
}

export type SaveValueResult = 'saved' | 'set-by-administrator' | ValueProblem;

let earlierSave: Promise<unknown> = Promise.resolve();

/** Save one value; an empty one goes back to the default. An address FLUJO reads on every use works at once. */
export function saveRuntimeValue(name: string, value: string): Promise<SaveValueResult> {
  const save = earlierSave.then(async (): Promise<SaveValueResult> => {
    const text = value.trim();
    const isLive = isLiveAddressName(name);
    const problem = await problemHere(name, text);
    if (problem) return problem;
    const { configured } = await readRuntimeEnvironmentFile();
    if (isLive && isSetByAdministrator(name, process.env, configured)) return 'set-by-administrator';
    await writeRuntimeEnvironmentFile({ ...configured, [name]: text });
    return 'saved';
  });
  earlierSave = save.catch(() => undefined);
  return save;
}

/** A value that has its own place in the app by now leaves the file once that place has kept it. */
export function moveOutOfRuntimeEnvironment(name: string, keep: (value: string) => Promise<void>): Promise<void> {
  const move = earlierSave.then(async () => {
    const value = (await readRuntimeEnvironmentFile(new Set([name]))).configured[name]?.trim();
    if (!value) return;
    await keep(value);
    await writeRuntimeEnvironmentFile((await readRuntimeEnvironmentFile()).configured);
    if (process.env[name]?.trim() === value) delete process.env[name];
  });
  earlierSave = move.catch(() => undefined);
  return move;
}
