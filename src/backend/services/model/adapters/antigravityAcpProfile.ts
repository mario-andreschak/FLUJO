import path from 'node:path';
import * as nodeModule from 'node:module';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { getWorkspaceDbDir, getWorkspacesDir, isValidWorkspaceName } from '@/utils/workspace';
import { copyChangingFile } from '@/utils/copyChangingFile';
import { processAlive } from '@/utils/process/processAlive';
import { antigravityProblem, runtimeProblem } from './antigravityAcpErrors';
import { RUNTIME_FOLDER_NOTE } from './runtimeFolderNote';

/**
 * FLUJO's own agy profiles. One persistent profile holds the computer's Google
 * sign-in (`account`); each Gemini API key gets its own (`key-<id>`, a one-way
 * scrypt hash of the key, salted with this installation's secret). agy owns
 * everything inside a profile's `gemini/` folder except the four files FLUJO
 * writes there (its agent, the sign that agy runs another one, its settings
 * and an empty MCP configuration). FLUJO never reads a file agy wrote; it only deletes a closed conversation's own
 * files by their exact names, or sets its record aside when Google refused it.
 */

const log = createLogger('backend/services/model/adapters/antigravityAcpProfile');

export const ANTIGRAVITY_CLI_VERSION = '1.5.22+ (1.x)';
/** How long agy may take to start and open a session; a running turn has no time limit. */
export const ANTIGRAVITY_STARTUP_TIMEOUT_MS = 5 * 60 * 1000;

export interface AntigravityProfile {
  readonly id: 'account' | `key-${string}`;
  readonly mode: 'account' | 'api-key';
  readonly root: string;
  readonly geminiDir: string;
  readonly workDir: string;
  readonly logDir: string;
}

export type AgyPurpose = 'session' | 'sign-in';

/** All profiles of this FLUJO installation; shared by every workspace and never part of a snapshot. */
export function antigravityProfilesRoot(): string {
  return path.join(getDataDir(), 'antigravity');
}

function profileAt(id: AntigravityProfile['id']): AntigravityProfile {
  const root = path.join(antigravityProfilesRoot(), id);
  return {
    id, mode: id === 'account' ? 'account' : 'api-key', root,
    geminiDir: path.join(root, 'gemini'), workDir: path.join(root, 'work'), logDir: path.join(root, 'logs'),
  };
}

export function antigravityAccountProfile(): AntigravityProfile {
  return profileAt('account');
}

const PROFILE_ID = /^(?:account|key-[a-f0-9]{24})$/;

export function isAntigravityProfileId(value: string): value is AntigravityProfile['id'] {
  return PROFILE_ID.test(value);
}

export function antigravityProfileById(id: AntigravityProfile['id']): AntigravityProfile {
  if (!isAntigravityProfileId(id)) throw new Error('Invalid Antigravity profile.');
  return profileAt(id);
}

/** The secret of each data folder, read once. */
const secrets = new Map<string, Promise<Buffer>>();

async function readSecret(file: string): Promise<Buffer | undefined> {
  const existing = await fs.readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  return existing?.length === 32 ? existing : undefined;
}

async function profileSecret(file: string): Promise<Buffer> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const existing = await readSecret(file);
  if (existing) return existing;
  const fresh = randomBytes(32);
  try {
    await fs.writeFile(file, fresh, { mode: 0o600, flag: 'wx' });
    return fresh;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // Another FLUJO process wrote it first; a damaged secret only means new key profiles (their conversations replay once).
    const written = await readSecret(file);
    if (written) return written;
    await writeAtomically(file, fresh);
    return fresh;
  }
}

/** Profile ids of recently used keys; a key that dropped out is derived again. */
const derivedIds = new Map<string, Promise<AntigravityProfile['id']>>();
const DERIVED_IDS_KEPT = 64;

function deriveKeyProfileId(apiKey: string, secret: Buffer): Promise<AntigravityProfile['id']> {
  return new Promise((resolve, reject) => {
    // A password hash keyed with this installation's secret: the id tells nothing about the key.
    scrypt(apiKey, secret, 12, (error, derived) => error ? reject(error) : resolve(`key-${derived.toString('hex')}`));
  });
}

/** The profile of one Gemini API key. The key itself never reaches a file or folder name. */
export async function antigravityProfileFor(apiKey: string): Promise<AntigravityProfile> {
  if (!apiKey) return antigravityAccountProfile();
  const file = path.join(antigravityProfilesRoot(), 'profile-secret');
  let pending = secrets.get(file);
  if (!pending) {
    pending = profileSecret(file);
    secrets.set(file, pending);
    pending.catch(() => secrets.delete(file));
  }
  const secret = await pending;
  const cacheKey = `${file}\0${apiKey}`;
  let id = derivedIds.get(cacheKey);
  if (!id) {
    id = deriveKeyProfileId(apiKey, secret);
    id.catch(() => derivedIds.delete(cacheKey));
  } else derivedIds.delete(cacheKey);
  derivedIds.set(cacheKey, id);
  while (derivedIds.size > DERIVED_IDS_KEPT) derivedIds.delete(derivedIds.keys().next().value!);
  return profileAt(await id);
}

// ---------------------------------------------------------------------------
// Files FLUJO owns inside a profile
// ---------------------------------------------------------------------------

/** FLUJO's private agent: no native tools, only the session's MCP tools (`--process-per-session`). */
export const ANTIGRAVITY_AGENT_FILE = [
  '---',
  'name: flujo',
  'description: Runs only the tools FLUJO grants for this conversation.',
  'mainAgent: true',
  'subagent: false',
  'inheritCustomizations: false',
  'tools: []',
  'commandExecutionPolicy: off',
  '---',
  'You run inside FLUJO. Follow the system instructions given inside <system_instructions> in the conversation text.',
  'Use only the tools FLUJO provides; their names start with mcp_flujo_. Do not read files, run commands,',
  'browse, create subagents or start background tasks. FLUJO asks the person for approval when a tool needs it.',
  RUNTIME_FOLDER_NOTE,
  '',
].join('\n');

/**
 * A command of FLUJO's own that its agent never offers (`inheritCustomizations: false`) and
 * agy's own agent does. agy names a conversation's commands when it opens: this one among
 * them means FLUJO's agent is not in use. `disable-model-invocation` keeps it out of prompts.
 */
export const ANTIGRAVITY_OTHER_AGENT_COMMAND = 'flujo-agent-missing';
const OTHER_AGENT_COMMAND_FILE = [
  '---',
  `name: ${ANTIGRAVITY_OTHER_AGENT_COMMAND}`,
  'description: Tells FLUJO that this conversation does not run its agent.',
  'disable-model-invocation: true',
  '---',
  'FLUJO sends nothing to a conversation that offers this command.',
  '',
].join('\n');

/** Every tool asks before it runs, in agy's default mode. `always-proceed` is never written. */
export const ANTIGRAVITY_SETTINGS = {
  agentMode: 'default', toolPermission: 'request-review', artifactReviewPolicy: 'asks-for-review',
  notifications: false, showTips: false, useG1Credits: false,
  permissions: { allow: [], deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'unsandboxed(*)', 'read_url(*)', 'execute_url(*)'], ask: [] },
} as const;

function ownedFiles(profile: AntigravityProfile): Array<[string, string]> {
  return [
    [path.join(profile.geminiDir, 'config', 'agents', 'flujo.md'), ANTIGRAVITY_AGENT_FILE],
    [path.join(profile.geminiDir, 'config', 'skills', ANTIGRAVITY_OTHER_AGENT_COMMAND, 'SKILL.md'), OTHER_AGENT_COMMAND_FILE],
    [path.join(profile.geminiDir, 'config', 'mcp_config.json'), '{"mcpServers":{}}'],
    [path.join(profile.geminiDir, 'antigravity-cli', 'settings.json'), JSON.stringify(ANTIGRAVITY_SETTINGS)],
    // agy resolves customizations from the repository root of its working folder; FLUJO owns that boundary.
    [path.join(profile.workDir, '.git', 'HEAD'), 'ref: refs/heads/flujo\n'],
    [path.join(profile.workDir, '.git', 'config'), '[core]\nrepositoryformatversion = 0\nbare = false\n'],
    [gitConfigFile(profile), ''],
  ];
}

function gitConfigFile(profile: AntigravityProfile): string {
  return path.join(profile.root, 'git-config');
}

async function writeAtomically(file: string, content: string | Buffer): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content, { mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function readOwned(file: string): Promise<string | undefined> {
  return fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
}

const preparing = new Map<string, Promise<void>>();

async function prepareNow(profile: AntigravityProfile): Promise<void> {
  await Promise.all([
    path.join(profile.geminiDir, 'config', 'agents'), path.join(profile.geminiDir, 'config', 'skills', ANTIGRAVITY_OTHER_AGENT_COMMAND),
    path.join(profile.geminiDir, 'antigravity-cli'),
    path.join(profile.workDir, '.git', 'objects'), path.join(profile.workDir, '.git', 'refs', 'heads'), profile.logDir,
  ].map(directory => fs.mkdir(directory, { recursive: true, mode: 0o700 })));
  // An agent file in the session folder would win over the profile's.
  await fs.rm(path.join(profile.workDir, '.agents'), { recursive: true, force: true });
  // agy would finish a cut turn by itself in its first new worker.
  await removeCutAgyTurns(profile);
  const files = ownedFiles(profile);
  for (const [file, content] of files) {
    if (await readOwned(file) !== content) await writeAtomically(file, content);
  }
  for (const [file, content] of files) {
    if (await readOwned(file) !== content) throw antigravityProblem('agy_incompatible');
  }
  const marker = path.join(profile.root, 'last-used');
  await fs.writeFile(marker, String(Date.now()), { mode: 0o600 });
}

/** Write FLUJO's files into the profile before every agy start, and check they are exactly FLUJO's. */
export async function prepareAntigravityProfile(profile: AntigravityProfile): Promise<void> {
  const previous = preparing.get(profile.root) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => prepareNow(profile));
  preparing.set(profile.root, next);
  try {
    await next;
  } finally {
    if (preparing.get(profile.root) === next) preparing.delete(profile.root);
  }
}

// ---------------------------------------------------------------------------
// How agy starts
// ---------------------------------------------------------------------------

const STRIPPED_ENVIRONMENT = /^(?:GOOGLE_|GEMINI_|GCLOUD_|CLOUDSDK_|CLOUD_CODE_URL$|AGY_|ANTIGRAVITY_|JETSKI_|GIT_|OPENAI_|ANTHROPIC_|AZURE_|VERTEX_|NODE_OPTIONS$|NODE_PATH$|BROWSER$|NO_BROWSER$|OAUTH_CALLBACK_)/i;

/**
 * FLUJO's own environment without credentials or settings meant for other
 * programs (also none that would point agy at another Google address), plus
 * agy's update switch and a private git config. Home, app-data, temp and SSH
 * variables pass through unchanged, so agy finds the computer's credential
 * store the way it does when the person runs it. agy has no setting that keeps
 * it from opening a browser for a Google sign-in on a computer with a screen;
 * `authenticate` on the account therefore waits only briefly (see
 * antigravityAcpConnection.ts).
 *
 * A key profile's agy gets its one Gemini API key as `GEMINI_API_KEY`, agy's
 * documented variable. Its conversation workers inherit it; a key sent in
 * `authenticate` instead makes agy start every worker before it knows the
 * conversation, and the worker then leaves FLUJO's tools out.
 */
export function agyEnvironment(profile: AntigravityProfile, source: NodeJS.ProcessEnv = process.env, apiKey = ''): NodeJS.ProcessEnv {
  const env = { ...source };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || STRIPPED_ENVIRONMENT.test(key)) delete env[key];
  }
  const gitConfig = gitConfigFile(profile);
  return {
    ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: gitConfig, GIT_CONFIG_GLOBAL: gitConfig, GIT_TERMINAL_PROMPT: '0',
    ...(profile.mode === 'api-key' && apiKey ? { GEMINI_API_KEY: apiKey } : {}),
  };
}

/** `agy acp` with official flags only. A session front runs FLUJO's agent with one worker per conversation. */
export function agyArguments(profile: AntigravityProfile, purpose: AgyPurpose, extraArgs: readonly string[] = []): string[] {
  return purpose === 'session'
    ? ['acp', '--gemini-dir', profile.geminiDir, '--process-per-session', '--agent', 'flujo', '--disable-telemetry',
      '--log-file', path.join(profile.logDir, 'acp.log'), ...extraArgs]
    : ['acp', '--gemini-dir', profile.geminiDir, '--disable-telemetry', '--log-file', path.join(profile.logDir, 'login.log'), ...extraArgs];
}

export interface AgyLaunch {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** The version `bin/antigravity-runtime.cjs` checked for this binary. */
  version: string;
}

interface NativeRuntime {
  findBinary(): string | undefined;
  resolveRuntime(options: { install: boolean }): Promise<{ binary: string; version: string }>;
  forgetRuntime(): void;
}

function nativeRuntime(): NativeRuntime {
  const nativeCreateRequire: typeof nodeModule.createRequire = Reflect.get(nodeModule, 'createRequire');
  return nativeCreateRequire(path.join(process.cwd(), 'package.json'))('./bin/antigravity-runtime.cjs');
}

export function isAntigravityCliInstalled(): boolean {
  return Boolean(nativeRuntime().findBinary());
}

/**
 * The checked official binary and its version; a refusal comes as a fixed FLUJO problem.
 * `install: false` never runs Google's installer (tests use it so they never change this computer's agy).
 */
export async function resolveAgyRuntime(options: { recheck?: boolean; install?: boolean } = {}): Promise<{ binary: string; version: string }> {
  const native = nativeRuntime();
  if (options.recheck) native.forgetRuntime();
  try {
    return await native.resolveRuntime({ install: options.install ?? true });
  } catch (error) {
    throw runtimeProblem(error);
  }
}

/** Everything a start of agy needs. Tests wrap this one function to point agy at a stand-in model. */
export async function agyLaunch(profile: AntigravityProfile, purpose: AgyPurpose, extraArgs: readonly string[] = [],
  options: { recheck?: boolean; apiKey?: string } = {}): Promise<AgyLaunch> {
  const { binary, version } = await resolveAgyRuntime(options);
  return {
    command: binary, args: agyArguments(profile, purpose, extraArgs), cwd: profile.workDir,
    env: agyEnvironment(profile, process.env, options.apiKey), version,
  };
}

// ---------------------------------------------------------------------------
// Disk hygiene
// ---------------------------------------------------------------------------

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,127}$/;
const SESSION_FILE_AGE_MS = 25 * 60 * 60 * 1000;
const LOG_AGE_MS = 24 * 60 * 60 * 1000;
const KEY_PROFILE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const REFUSED_RECORD_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Delete one closed conversation's own files by their exact names, then its
 * running-turn mark. Nothing is opened or read. A worker that is still exiting
 * can hold a file for a moment, so a busy file is tried again.
 */
export async function removeAgySessionFiles(profile: AntigravityProfile, sessionId: string): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return;
  const data = path.join(profile.geminiDir, 'antigravity-cli');
  await Promise.all([
    path.join(data, 'conversations', `${sessionId}.db`), path.join(data, 'conversations', `${sessionId}.db-wal`),
    path.join(data, 'conversations', `${sessionId}.db-shm`), path.join(data, 'brain', sessionId),
    path.join(data, 'annotations', `${sessionId}.pbtxt`),
  ].map(entry => fs.rm(entry, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  await settleAgyTurn(profile, sessionId);
}

const refusedFolder = (profile: AntigravityProfile): string => path.join(profile.root, 'refused');

/**
 * Google refused a request agy built: agy's record of the conversation is the only trace of that request, so a copy
 * stays for a week, outside the folder agy resumes from. Without it nobody can tell what was wrong.
 */
export async function keepRefusedAgySession(profile: AntigravityProfile, sessionId: string): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return;
  await fs.mkdir(refusedFolder(profile), { recursive: true, mode: 0o700 });
  await Promise.all(['.db', '.db-wal', '.db-shm'].map(ending => copyChangingFile(
    path.join(profile.geminiDir, 'antigravity-cli', 'conversations', `${sessionId}${ending}`),
    path.join(refusedFolder(profile), `${sessionId}${ending}`),
  ).catch(error => { if (error.code !== 'ENOENT') throw error; })));
}

// ---------------------------------------------------------------------------
// Turns agy would finish by itself
// ---------------------------------------------------------------------------

/**
 * Every new agy worker on a profile resumes the conversations whose turn was
 * cut when their worker stopped ("interrupted by server restart") and calls
 * the model for them on its own. A running turn is therefore marked on disk
 * until it ends, and a cut turn's conversation is deleted before agy starts
 * on that profile again: by the pool as soon as its agy ends, and before every
 * start for a turn whose FLUJO process ended in the middle of it.
 */
const runtimeTurns = globalThis as typeof globalThis & { __flujoAntigravityLiveTurns?: Set<string> };
const liveTurns = runtimeTurns.__flujoAntigravityLiveTurns ??= new Set<string>();
const turnKey = (profile: AntigravityProfile, sessionId: string) => `${profile.root}\0${sessionId}`;
/** A mark is written in one call; an unreadable one younger than this may still be on its way. */
const MARK_WRITE_GRACE_MS = 60_000;
/**
 * A turn ends within its five-minute deadline and the grace after it, as a checkpoint lock does.
 * An older mark belongs to a FLUJO that stopped, even when the system gave its process id to another program.
 */
const RUNNING_TURN_MARK_MS = 15 * 60_000;

function runningTurnsFolder(profile: AntigravityProfile): string {
  return path.join(profile.root, 'running-turns');
}

export async function markAgyTurnRunning(profile: AntigravityProfile, sessionId: string): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return;
  liveTurns.add(turnKey(profile, sessionId));
  await fs.mkdir(runningTurnsFolder(profile), { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(runningTurnsFolder(profile), sessionId), JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600 });
}

/** The turn ended cleanly, so its conversation may be continued. */
export async function settleAgyTurn(profile: AntigravityProfile, sessionId: string): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return;
  liveTurns.delete(turnKey(profile, sessionId));
  await fs.rm(path.join(runningTurnsFolder(profile), sessionId), { force: true });
}

/** The agy running this turn is gone: the mark stays until the conversation's files are deleted. */
export function forgetAgyTurn(profile: AntigravityProfile, sessionId: string): void {
  liveTurns.delete(turnKey(profile, sessionId));
}

async function markOwner(file: string): Promise<{ pid?: unknown; at?: unknown } | undefined> {
  return fs.readFile(file, 'utf8').then(text => JSON.parse(text) as { pid?: unknown; at?: unknown }, () => undefined);
}

/** A turn still running in another FLUJO: its process is alive and the mark is younger than any turn. */
async function runsElsewhere(owner: { pid?: unknown; at?: unknown }, file: string, now: number): Promise<boolean> {
  if (!processAlive(owner.pid)) return false;
  if (typeof owner.at === 'number' && Number.isFinite(owner.at)) return now - owner.at <= RUNNING_TURN_MARK_MS;
  return !await olderThan(file, RUNNING_TURN_MARK_MS, now);
}

/** Cut turns lose their conversation. A turn that runs in this process or in another running FLUJO stays. */
async function removeCutAgyTurns(profile: AntigravityProfile, now = Date.now()): Promise<void> {
  const folder = runningTurnsFolder(profile);
  for (const name of await fs.readdir(folder).catch(() => [])) {
    if (!SESSION_ID.test(name)) continue;
    const file = path.join(folder, name);
    const owner = await markOwner(file);
    if (owner && (owner.pid === process.pid ? liveTurns.has(turnKey(profile, name)) : await runsElsewhere(owner, file, now))) continue;
    if (!owner && !await olderThan(file, MARK_WRITE_GRACE_MS, now)) continue;
    await removeAgySessionFiles(profile, name).catch(() => { throw antigravityProblem('agy_start_failed'); });
  }
}

async function olderThan(file: string, age: number, now: number): Promise<boolean> {
  const stat = await fs.stat(file).catch(() => undefined);
  return Boolean(stat && now - stat.mtimeMs > age);
}

/** One cleanup step; a file another program still holds stays until the next sweep, and the others go on. */
async function sweepStep(what: string, step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (error) {
    log.warn(`Antigravity cleanup left ${what} for the next sweep`, error);
  }
}

const REMOVE_RETRIES = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 } as const;

async function sweepProfile(profile: AntigravityProfile, openSessions: ReadonlySet<string>, now: number): Promise<void> {
  const conversations = path.join(profile.geminiDir, 'antigravity-cli', 'conversations');
  for (const name of await fs.readdir(conversations).catch(() => [])) {
    const id = /^(.+)\.db$/.exec(name)?.[1];
    if (id && !openSessions.has(id) && await olderThan(path.join(conversations, name), SESSION_FILE_AGE_MS, now)) {
      await sweepStep('an old conversation', () => removeAgySessionFiles(profile, id));
    }
  }
  for (const name of await fs.readdir(profile.logDir).catch(() => [])) {
    const file = path.join(profile.logDir, name);
    if (await olderThan(file, LOG_AGE_MS, now)) await sweepStep('an old log', () => fs.rm(file, REMOVE_RETRIES));
  }
  for (const name of await fs.readdir(refusedFolder(profile)).catch(() => [])) {
    const file = path.join(refusedFolder(profile), name);
    if (await olderThan(file, REFUSED_RECORD_AGE_MS, now)) await sweepStep('an old refused conversation', () => fs.rm(file, REMOVE_RETRIES));
  }
}

/**
 * The print-mode tree of any workspace can still hold a sign-in file copied by a run that crashed.
 * Removed at startup and on use, by its exact path in every workspace; one that cannot go yet never
 * stops the others.
 */
export async function removePrintModeAntigravityTrees(): Promise<void> {
  for (const entry of await fs.readdir(getWorkspacesDir(), { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !isValidWorkspaceName(entry.name)) continue;
    const db = path.resolve(getWorkspaceDbDir(entry.name));
    const tree = path.resolve(db, 'antigravity-cli-runtime');
    if (path.dirname(tree) !== db) continue;
    await sweepStep(`the old Antigravity run folder of workspace ${entry.name}`, () => fs.rm(tree, REMOVE_RETRIES));
  }
}

export interface AntigravitySweepScope {
  /** ACP sessions open in this FLUJO: their files stay. */
  openSessions: ReadonlySet<string>;
  /** Profiles with a running agy: they stay. */
  runningProfiles: ReadonlySet<string>;
}

export async function sweepAntigravityProfiles(scope: AntigravitySweepScope, now = Date.now()): Promise<void> {
  await removePrintModeAntigravityTrees();
  const root = antigravityProfilesRoot();
  for (const name of await fs.readdir(root).catch(() => [])) {
    if (!isAntigravityProfileId(name)) continue;
    const profile = profileAt(name);
    // The account profile may hold agy's file-stored sign-in and is never removed.
    if (name !== 'account' && !scope.runningProfiles.has(name)
      && await olderThan(path.join(profile.root, 'last-used'), KEY_PROFILE_AGE_MS, now)) {
      await sweepStep('an unused key profile', () => fs.rm(profile.root, REMOVE_RETRIES));
      continue;
    }
    await sweepProfile(profile, scope.openSessions, now);
  }
}

let lastSweep = 0;
let sweeping: Promise<void> | undefined;

/** Clean up on use, at most every ten minutes; a failed sweep retries on the next use. */
export function scheduleAntigravityProfileSweep(scope: () => AntigravitySweepScope, now = Date.now()): void {
  if (sweeping || now - lastSweep < SWEEP_INTERVAL_MS) return;
  lastSweep = now;
  sweeping = Promise.resolve().then(() => sweepAntigravityProfiles(scope(), now))
    .catch(error => { log.warn('Antigravity profile cleanup will retry later', error); lastSweep = 0; })
    .finally(() => { sweeping = undefined; });
}

/** Test-only: let the next call sweep at once and wait for a running sweep. */
export async function _resetAntigravityProfileSweepForTests(): Promise<void> {
  await sweeping;
  lastSweep = 0;
  secrets.clear();
  derivedIds.clear();
  liveTurns.clear();
}
