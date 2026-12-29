import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { simpleGit, type SimpleGit } from 'simple-git';
import { LONG_PATHS } from '@/utils/git/longPaths';
import { withConversationLogEvents } from '@/backend/execution/flow/conversationLog';
import { createMcpInstallerEnvironment } from '@/backend/services/mcp/installerEnvironment';
import type { NodeChangedFilesEvent } from '@/shared/types/execution/events';
import { createLogger } from '@/utils/logger';
import { askEarlierFiles, earlierFilesFolder, type AdoptedFile, type CallFacts } from './earlierFilesWorker';

/**
 * FLUJO 3.51 and older kept files of git folders in a git repository per folder. What a chat or a linked machine
 * changed then is taken over when somebody asks for it. Nothing is written there any more.
 */

const log = createLogger('backend/services/earlierFiles/oldFileStates');

/** A command line holds only so many characters (32,767 on Windows). */
const NAMES_PER_COMMAND = 100;
const UNKNOWN: AdoptedFile = { mode: 0o644 };

interface OldVersion {
  mode: number;
  /** The name of its content in the repository. */
  id: string;
}
interface OldFile {
  name: string;
  was: OldVersion | 'unknown' | null;
  now: OldVersion | 'unknown' | null;
}

const isOldState = (name: string) => /^[0-9a-f]{16}$/.test(name);
/** It names the folder it is about, and Git refuses to work once that is gone. Told to work where it is, it does not look there. */
const repositoryOf = (folder: string) => simpleGit({
  baseDir: path.join(earlierFilesFolder(), createHash('sha1').update(path.resolve(folder)).digest('hex').slice(0, 16), 'git'), config: [LONG_PATHS],
  allowEnvironment: ['GIT_WORK_TREE'],
}).env({ ...createMcpInstallerEnvironment(), GIT_WORK_TREE: '.' });

async function versionsAt(git: SimpleGit, state: string, names: string[]): Promise<Map<string, OldVersion>> {
  const found = new Map<string, OldVersion>();
  for (let at = 0; at < names.length; at += NAMES_PER_COMMAND) {
    const listed = await git.raw(['--literal-pathspecs', 'ls-tree', '-r', '-z', state, '--', ...names.slice(at, at + NAMES_PER_COMMAND)]);
    for (const [, mode, id, name] of listed.matchAll(/(\d+) blob (\w+)\t([^\0]+)\0/g)) found.set(name, { mode: Number.parseInt(mode, 8), id });
  }
  return found;
}

async function takeOver(folder: string, git: SimpleGit | undefined, files: OldFile[], call: CallFacts & { toolCall: string }, at: number): Promise<number> {
  const contents = new Map<string, Promise<AdoptedFile>>();
  const read = (version: OldFile['was']): Promise<AdoptedFile> | null => {
    if (!version) return null;
    if (version === 'unknown' || !git) return Promise.resolve(UNKNOWN);
    const known = contents.get(version.id)
      ?? git.binaryCatFile(['blob', version.id]).then((data: Buffer) => ({ data, mode: version.mode }), () => UNKNOWN);
    contents.set(version.id, known);
    return known;
  };
  return askEarlierFiles('adopt', {
    call, at,
    files: await Promise.all(files.map(async ({ name, was, now }) => ({ path: path.join(folder, name), was: await read(was), now: await read(now) }))),
  });
}

async function takeOverStep(chat: string, { root, startSnapshot, endSnapshot, changedFiles, node, timestamp }: NodeChangedFilesEvent): Promise<void> {
  const git = await Promise.resolve().then(() => repositoryOf(root)).catch(() => undefined);
  const names = changedFiles.map(({ path: name }) => name);
  const at = (state: string) => git ? versionsAt(git, state, names).catch(() => undefined) : undefined;
  const [before, after] = [await at(startSnapshot), await at(endSnapshot)];
  await takeOver(root, git, changedFiles.map(({ path: name, status }) => ({
    name,
    was: before ? before.get(name) ?? null : /^A/i.test(status) ? null : 'unknown',
    now: after ? after.get(name) ?? null : /^D/i.test(status) ? null : 'unknown',
  })), { chat, conversation: chat, node: node?.nodeName, toolCall: endSnapshot }, timestamp);
}

const host = globalThis as typeof globalThis & { __flujoTakenOverChats?: Map<string, Promise<void>> };

/** Once per chat, and not at all where no older FLUJO ever ran. */
export function takeOverChat(chat: string): Promise<void> {
  const taken = host.__flujoTakenOverChats ??= new Map();
  const key = `${earlierFilesFolder()} ${chat}`;
  const known = taken.get(key) ?? (async () => {
    const names = await fs.readdir(earlierFilesFolder()).catch(() => []);
    if (!names.some(isOldState)) return;
    const steps = await withConversationLogEvents(chat, async events => (events ?? []).filter(event => event.type === 'node:changed-files'));
    for (const step of steps) await takeOverStep(chat, step);
  })().catch(error => {
    log.warn('What an older FLUJO kept of the files of a chat could not be read', error);
    taken.delete(key);
  });
  taken.set(key, known);
  return known;
}

/** The change of a linked machine as an older FLUJO noted it: `<mode> <content>` before and after. */
export async function takeOverMachineChange(folder: string, state: string, files: Array<{ path: string; was: string | null; now: string | null }>, machine: string, at: number): Promise<number> {
  const version = (noted: string | null): OldVersion | null => {
    const [mode, id] = noted?.split(' ') ?? [];
    return id ? { mode: Number.parseInt(mode, 8), id } : null;
  };
  const git = await Promise.resolve().then(() => repositoryOf(folder)).catch(() => undefined);
  return takeOver(folder, git, files.map(({ path: name, was, now }) => ({ name, was: version(was), now: version(now) })), { machine, toolCall: state }, at);
}
