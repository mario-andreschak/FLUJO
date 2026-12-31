import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { leadsTo, realFolderOf } from '@/backend/services/approvals/chatPlace';
import type { TouchedFiles } from '@/backend/services/approvals/needsApproval';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { chatAboveOf } from '@/backend/execution/flow/summarizeConversation';
import { askerOfWork } from '@/backend/services/projects/chatFolder';
import { linkedMachineAtWork, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { noteFileChanges } from '@/backend/services/fleet/machineChanges';
import { programsHaveEnded, runOfOwnerScope, saysProgramGoesOn } from '@/backend/services/mcp/ownerScope';
import { toolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import type { ChangedFileInTalk, FileChangeKind } from '@/shared/types/earlierFiles';
import { createLogger } from '@/utils/logger';
import { askEarlierFiles, askEarlierFilesBeforeCall, type CallFacts, type NamedFile } from './earlierFilesWorker';
import { filesNamed } from './namedFiles';
import { shownPaths } from './shownPaths';

/**
 * Keeps how files are before a call of a tool, and notes what it changed. Every call of every AI, helper, automation,
 * linked machine and outside program goes through `callTool` (mcp/tools.ts), and this is called there and nowhere else.
 */

const log = createLogger('backend/services/earlierFiles/filesOfCall');

/** Next to what an AI takes to think, a person does not notice this. What is not looked at by then is looked at while the call runs. */
const WAIT_MS = 2000;
/** What a program changes while it goes on is told from then on, more and more rarely. */
const TELL_AFTER_MS = 1000;
/** Looking takes no more of the time than one part in so many. */
const REST_FOR_EACH_LOOK = 20;
/** The talk names these and says how many others there are; the details list all. */
const NAMED_IN_TALK = 200;
const statusOf: Record<FileChangeKind, string> = { new: 'A', changed: 'M', moved: 'R', deleted: 'D' };

export interface CallOnFiles {
  serverName: string;
  toolName: string;
  args: Record<string, unknown>;
  conversationId?: string;
  callerNodeId?: string;
  ownerScope?: string;
  marks: () => Promise<ToolAnnotations | undefined>;
  /** Somebody stops the call. */
  signal?: AbortSignal;
}

export interface KeptCall {
  /** Reads from the app's answer whether something it started goes on (`_meta.flujo.running`). */
  answered: (answer: unknown) => void;
  end: () => Promise<void>;
}

interface Touched {
  named: NamedFile[];
  folders: string[];
  isElsewhere: boolean;
}

const isFolder = async (folder: string) =>
  await fs.stat(folder).then(stat => stat.isDirectory(), () => false) && await leadsTo(folder) === folder;
const isInside = (folder: string, file: string) => {
  const rest = path.relative(folder, file);
  return !/^\.\.([\\/]|$)/.test(rest) && !path.isAbsolute(rest);
};

const MOVES = /move|rename/i, DELETES = /delete|remove|unlink|trash/i;
const IS_TARGET = /dest|target|new|^to$/i;
const SAYS_WHERE = /path|file|folder|dir|dest|source|target|output|^(to|from)$/i;

/** The files the arguments of an app of somebody else name. */
function namedByApp(tool: string, args: Record<string, unknown>, start: string): TouchedFiles['files'] {
  return Object.entries(args).flatMap(([key, value]) => [value].flat().flatMap((word): TouchedFiles['files'] => {
    if (typeof word !== 'string' || word.length === 0 || /[\n\0]/.test(word)) return [];
    const isUrl = /^file:/i.test(word) && URL.canParse(word);
    if (!isUrl && !path.isAbsolute(word) && !(SAYS_WHERE.test(key) && !/^[a-z][\w+.-]+:/i.test(word))) return [];
    const file = isUrl ? fileURLToPath(word) : path.resolve(start, word);
    if (MOVES.test(tool)) return [IS_TARGET.test(key) ? { file, how: 'changed', isTarget: true } : { file, how: 'moved' }];
    return [{ file, how: DELETES.test(tool) ? 'deleted' : 'changed' }];
  }));
}

const prepare = (folder: string) => void askEarlierFiles('prepare', { folders: [folder] })
  .catch(error => log.debug('The folder of a chat was not looked at ahead of time', error));

/** While the AI thinks there is time to look at the folder its next command can change. */
export function lookAtChatFolder(conversationId: string, rootConversationId?: string): void {
  void realFolderOf(conversationId, rootConversationId).then(folder => folder && prepare(folder), () => undefined);
}

/** What a call can change. Nothing: it only reads, or it changes no files on this computer. */
async function touchedBy({ serverName, toolName, args, conversationId, marks }: CallOnFiles, rootId: string | undefined): Promise<Touched | undefined> {
  const [{ actionOfApp }, { chatPlaceOf }, { filesTouchedBy }] = await Promise.all([
    import('@/backend/services/approvals/toolAction'),
    import('@/backend/services/approvals/chatPlace'),
    import('@/backend/services/approvals/needsApproval'),
  ]);
  const { action, runsHere, isForwarded } = await actionOfApp(serverName, toolName, args, {});
  // The call FLUJO's own app makes in turn comes by here as well.
  if (isForwarded || action.kind === 'own' || action.kind === 'browser' || action.kind === 'flujo' || (action.kind === 'app' && !runsHere)) return undefined;
  const place = await chatPlaceOf(conversationId, rootId);
  const touched = action.kind === 'app'
    ? (await marks())?.readOnlyHint ? undefined : { files: namedByApp(toolName, args, place.start), folders: [], isOpenEnded: true }
    : await filesTouchedBy(action, place);
  if (!touched || (touched.files.length === 0 && !touched.isOpenEnded)) {
    if (place.folder) prepare(place.folder);
    return undefined;
  }
  const files = await filesNamed(touched.files);
  const isLookedAt = await Promise.all(files.map(async ({ file, how }) => how === 'changed' && await isFolder(file)));
  const wanted = action.kind === 'files' ? [] : [...(place.folder ? [place.folder] : []), ...touched.folders];
  const all = [...new Set([...wanted, ...files.filter((_file, index) => isLookedAt[index]).map(({ file }) => file)])];
  /** Everything a person has lies below these; nobody waits until all of that is compared. */
  const isEverything = (folder: string) => folder !== place.folder && isInside(folder, place.home);
  const folders = all.filter(folder => !isEverything(folder) && !all.some(other => other !== folder && !isEverything(other) && isInside(other, folder)));
  return {
    named: files.filter((_file, index) => !isLookedAt[index]),
    folders,
    isElsewhere: touched.isOpenEnded || all.some(isEverything),
  };
}

function rootChatOf(own: string): string {
  const states = getConversationStates();
  const seen = new Set<string>();
  let at = own;
  for (;;) {
    seen.add(at);
    const state = states.get(at);
    const next = state?.rootConversationId ?? (state && chatAboveOf(state)) ?? (at === own ? askerOfWork() : undefined);
    if (!next || seen.has(next)) return at;
    at = next;
  }
}

function factsOf({ serverName, toolName, conversationId, ownerScope }: CallOnFiles): CallFacts {
  const made = toolCallOfRun();
  const own = conversationId ?? made?.conversationId ?? runOfOwnerScope(ownerScope)?.conversationId;
  const state = own ? getConversationStates().get(own) : undefined;
  const step = made?.node && state?.answer?.by.steps?.[made.node.nodeId];
  return {
    app: serverName,
    tool: toolName,
    ...(own ? { conversation: own, chat: rootChatOf(own) } : {}),
    ...(made ? { toolCall: made.toolCallId } : {}),
    ...(step ? { node: step } : {}),
    ...(linkedMachineAtWork() ? { machine: linkedMachineAtWork() } : {}),
  };
}

/** The folder of the project a folder belongs to: the one with its git history, else the folder itself. */
async function projectOf(folder: string): Promise<string> {
  for (let at = folder; path.dirname(at) !== at; at = path.dirname(at)) {
    if (await fs.access(path.join(at, '.git')).then(() => true, () => false)) return at;
  }
  return folder;
}

/** Tells the chat, and the main chat of a helper, which files a call changed. */
async function tell(call: number, facts: CallFacts, folders: string[]): Promise<void> {
  const { files } = await askEarlierFiles('list', { selection: { calls: [call] } });
  if (facts.machine) {
    const changed = files.length > 0 ? files.map(({ path: file }) => folders.find(root => isInside(root, file)) ?? path.dirname(file)) : folders;
    for (const folder of new Set(await Promise.all([...new Set(changed)].map(projectOf)))) await noteFileChanges(folder, call);
  }
  if (files.length === 0) return;
  for (const conversationId of new Set([facts.conversation, facts.chat])) {
    if (!conversationId) continue;
    const shown = await shownPaths(conversationId);
    const named = files.slice(0, NAMED_IN_TALK).map(({ path: file, kind, from }): ChangedFileInTalk => ({
      path: shown(file), file, status: statusOf[kind], call, ...(from ? { from: shown(from) } : {}),
    }));
    if (files.length > named.length) named.at(-1)!.others = { count: files.length - named.length };
    executionEventBus.emit(conversationId, {
      type: 'files:changed', files: named,
      ...(facts.toolCall && conversationId === facts.conversation ? { toolCallId: facts.toolCall } : {}),
    });
  }
}

/** Notes what a call has changed until now, and says whether that is news. */
type Settle = (isLast: boolean) => Promise<boolean>;

const host = globalThis as typeof globalThis & { __flujoCallsThatGoOn?: Map<string, Settle[]> };
/** The calls whose programs FLUJO waits for, by the app and who made them: an app only says when all programs of a caller have ended. */
const followed = host.__flujoCallsThatGoOn ??= new Map<string, Settle[]>();

/** Waits until the programs of a caller have ended. An app that cannot wait answers at once. */
async function untilEnded(caller: string, calls: Settle[], { serverName, ownerScope, callerNodeId }: CallOnFiles): Promise<void> {
  let count: number;
  let isKnown: boolean;
  do {
    count = calls.length;
    isKnown = await runForLinkedMachine(undefined, () => programsHaveEnded(serverName, ownerScope, callerNodeId));
  } while (isKnown && calls.length !== count);
  followed.delete(caller);
}

/** Before a call: keeps the files it can change. Nothing here ever stops a call. */
export async function keepFilesOfCall(made: CallOnFiles): Promise<KeptCall | undefined> {
  const facts = factsOf(made);
  let id: number, folders: string[];
  try {
    const touched = await touchedBy(made, facts.chat);
    if (!touched) return undefined;
    folders = touched.folders;
    const begun = await askEarlierFilesBeforeCall('begin', { call: { ...facts, isElsewhere: touched.isElsewhere }, named: touched.named, folders, wait: WAIT_MS }, {
      signal: made.signal,
      onLate: ({ id: late }) => void askEarlierFiles('end', { call: late }).catch(error => log.debug('A call nobody waited for was not ended', error)),
    });
    id = begun.id;
    if (begun.notKept.length > 0) log.warn(`${begun.notKept.length} file(s) could not be kept before ${made.serverName}/${made.toolName}`);
  } catch (error) {
    log.warn(`What ${made.serverName}/${made.toolName} changes cannot be taken back`, error);
    return undefined;
  }
  const caller = `${made.serverName} ${made.ownerScope ?? made.callerNodeId ?? ''}`;
  let goesOn = false;
  const settle: Settle = AsyncLocalStorage.bind(async (isLast: boolean) => {
    try {
      const { isNews } = await askEarlierFiles('end', { call: id, goesOn: !isLast });
      if (isNews) await tell(id, facts, folders);
      return isNews;
    } catch (error) {
      log.warn(`What ${made.serverName}/${made.toolName} changed could not be noted`, error);
      return false;
    }
  });
  const follow = async () => {
    const others = followed.get(caller);
    if (others) {
      others.push(settle);
      return;
    }
    const calls = [settle];
    followed.set(caller, calls);
    const settleAll = async (isLast: boolean) => (await Promise.all(calls.map(one => one(isLast)))).includes(true);
    const ended = untilEnded(caller, calls, made).then(() => true);
    for (let rest = TELL_AFTER_MS; !await Promise.race([ended, sleep(rest, false, { ref: false })]);) {
      const began = Date.now();
      const isNews = await settleAll(false);
      rest = Math.max(isNews ? rest * 2 : rest, REST_FOR_EACH_LOOK * (Date.now() - began));
    }
    await settleAll(true);
  };
  return {
    answered: (answer) => {
      goesOn = saysProgramGoesOn(answer);
    },
    end: async () => {
      const settled = settle(!goesOn);
      if (goesOn) void settled.then(follow);
      await Promise.race([settled, sleep(WAIT_MS, undefined, { ref: false })]);
    },
  };
}
