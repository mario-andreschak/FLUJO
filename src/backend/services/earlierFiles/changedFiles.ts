import { setImmediate as nextTurn } from 'node:timers/promises';
import partition from 'lodash/partition';
import { appendRawForState, withLoggedMessages } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { realFolderOf } from '@/backend/services/approvals/chatPlace';
import { onlyFoldersFor } from '@/backend/services/mcp/appUse';
import { isInside } from '@/backend/services/mcp/internal/confinement';
import { whichAreInFolders } from '@/backend/services/projects/ownFolders';
import { RefusedError } from '@/shared/refusal';
import type { BroughtBack, BroughtBackFiles, FileChange, FileChanges, FileStep } from '@/shared/types/earlierFiles';
import { askEarlierFiles, type CallFacts, type Selection } from './earlierFilesWorker';
import { lineDifferences, type LineDifferences } from './lineDifferences';
import { takeOverChat } from './oldFileStates';
import { shownPaths } from './shownPaths';

/** What was changed, for the person who looks at it, and the way back. */

/** A person waits for the list no longer than this for how many lines differ. */
const COUNTING_MS = 700;
const COUNTED_AT_ONCE = 20;

const chatOf = (selection: Selection) => 'chat' in selection ? selection.chat : undefined;
/** The chat with the other versions of it that are asked about. */
const versionsOf = (selection: Selection): readonly string[] => 'chat' in selection && selection.chat ? selection.versions ?? [selection.chat] : [];

interface FileAtPlace {
  path: string;
  /** Where a moved file was. */
  from?: string;
}

const foldersInReach = async (chat: string | undefined) => onlyFoldersFor(chat && await realFolderOf(chat));

async function filesOutside(folders: readonly string[], files: readonly FileAtPlace[]): Promise<ReadonlySet<string>> {
  const placesOf = ({ path, from }: FileAtPlace) => from ? [path, from] : [path];
  const within = await whichAreInFolders(files.flatMap(placesOf), folders);
  return new Set(files.filter(file => !placesOf(file).every(place => within.has(place))).map(({ path }) => path));
}

/** Those of these files the person who asks may neither read nor change: they lie outside the project of the chat. */
async function filesOutOfReach(chat: string | undefined, files: readonly FileAtPlace[]): Promise<ReadonlySet<string>> {
  const folders = await foldersInReach(chat);
  return folders ? filesOutside(folders, files) : new Set();
}

export async function assertInReach(selection: Selection, files: readonly string[]): Promise<void> {
  if ((await filesOutOfReach(chatOf(selection), files.map(path => ({ path })))).size === 0) return;
  throw new RefusedError('Only people who may use the computer FLUJO runs on can look at files outside the project.', 403, 'HOST_ACCESS_REQUIRED');
}

async function countLines(selection: Selection, files: FileChange[]): Promise<void> {
  const until = Date.now() + COUNTING_MS;
  for (let at = 0; at < files.length; at += COUNTED_AT_ONCE) {
    const some = new Map(files.slice(at, at + COUNTED_AT_ONCE).map(file => [file.path, file]));
    for (const { path, was, now } of await askEarlierFiles('texts', { selection, files: [...some.keys()] })) {
      if (Date.now() > until) return;
      const { added, removed, noLines } = lineDifferences(was, now);
      if (!noLines) Object.assign(some.get(path)!, { added, removed });
      await nextTurn();
    }
  }
}

/** Whether the talk names changes that were not taken back. */
async function namesChanges(chat: string): Promise<boolean> {
  const state = await loadConversationState(chat);
  return state !== undefined && shownMessages(await withLoggedMessages(state)).some(({ changedFiles }) => changedFiles?.some(({ back }) => back === undefined));
}

/** The files that differ from how they were before the chosen calls, the newest first. */
export async function changedFiles(selection: Selection): Promise<FileChanges> {
  const chat = chatOf(selection);
  await Promise.all(versionsOf(selection).map(takeOverChat));
  const [{ files, asBefore, isElsewhere, goesOn }, shown] = await Promise.all([askEarlierFiles('list', { selection }), shownPaths(chat)]);
  const outOfReach = await filesOutOfReach(chat, files);
  return {
    files: files.map((file): FileChange => ({
      ...file, shown: shown(file.path), ...(file.from ? { from: shown(file.from) } : {}),
      ...(outOfReach.has(file.path) ? { isOutOfReach: true, canComeBack: false, isThere: false } : {}),
    }))
      .sort((left, right) => right.at - left.at || left.shown.localeCompare(right.shown)),
    asBefore: asBefore.map(file => ({ ...file, shown: shown(file.path) })), isElsewhere, goesOn,
    isForgotten: chat !== undefined && files.length + asBefore.length === 0 && await namesChanges(chat),
  };
}

/** The same with how many lines came and went, as far as that is known soon. */
export async function countedFiles(selection: Selection): Promise<FileChanges> {
  const changes = await changedFiles(selection);
  await countLines(selection, changes.files.filter(({ kind, isOutOfReach }) => kind !== 'moved' && !isOutOfReach));
  return changes;
}

/** What each step made of one file, the newest first. */
export async function stepsOfFile(selection: Selection, file: string): Promise<FileStep[]> {
  await assertInReach(selection, [file]);
  const [steps, shown] = await Promise.all([askEarlierFiles('steps', { selection, file }), shownPaths(chatOf(selection))]);
  return steps.map(({ call, at, kind, from, isBack, node, was, now }) => ({
    id: call, at, kind, isBack, ...(from ? { from: shown(from) } : {}), ...(node ? { node } : {}), ...lineDifferences(was, now),
  }));
}

/** How a file differs from before all the chosen calls. */
export async function differencesOf(selection: Selection, files: string[]): Promise<Map<string, LineDifferences>> {
  await assertInReach(selection, files);
  const texts = await askEarlierFiles('texts', { selection, files });
  return new Map(texts.map(({ path, was, now }) => [path, lineDifferences(was, now)]));
}

interface WayBack {
  paths?: string[];
  chat?: string;
  call?: CallFacts;
  /** The way back these files stayed at before. They belong to it then, so that taking it back in turn has them too. */
  again?: number;
}

/** The files a way back is about, by whether the person who asks may change them. `paths` stays as it was where they may change all. */
async function inAndOutOfReach(selection: Selection, chat: string | undefined, paths: string[] | undefined) {
  const folders = await foldersInReach(chat);
  if (!folders) return { paths, left: [], allowed: undefined };
  const { files } = await askEarlierFiles('list', { selection });
  const outOfReach = await filesOutside(folders, files);
  const isAsked = ({ path, from, isUnsure }: { path: string; from?: string; isUnsure: boolean }) =>
    paths ? paths.some(asked => isInside(asked, path) || (from !== undefined && isInside(asked, from))) : !isUnsure;
  const [left, within] = partition(files.filter(isAsked).map(({ path }) => path), path => outOfReach.has(path));
  return { paths: within, left, allowed: files.map(({ path }) => path).filter(path => !outOfReach.has(path)) };
}

/** Another try can bring these back; with everything else that stays it would do the same again. */
const isWorthAnotherTry = (outcome: BroughtBack) => outcome === 'held' || outcome === 'noRoom';

/** Brings files back, all of the choice or some. A chat shows in its talk that they are back, in each version the choice is about. */
export async function bringBackFiles(selection: Selection, { paths: asked, chat, call = {}, again }: WayBack): Promise<BroughtBackFiles> {
  const versions = chat ? versionsOf(selection) : [];
  await Promise.all(versions.map(takeOverChat));
  const { paths, left, allowed } = await inAndOutOfReach(selection, chat ?? chatOf(selection), asked);
  const { call: id, results, alsoBack } = await askEarlierFiles('bringBack', { selection, paths, allowed, again, isAll: asked === undefined, call: { ...call, ...(chat ? { chat, conversation: chat } : {}) } });
  results.push(...left.map(path => ({ path, outcome: 'outOfReach' as const, calls: [] })));
  const isTold = new Set([...results.map(({ path }) => path), ...alsoBack.files]);
  results.push(...asked?.filter(path => !isTold.has(path) && !results.some(found => isInside(path, found.path))).map(path => ({ path, outcome: 'notKept' as const, calls: [] })) ?? []);
  const back = results.filter(({ outcome }) => outcome === 'back');
  const backFiles = [...back.map(({ path }) => path), ...alsoBack.files];
  const backCalls = [...new Set([...back.flatMap(({ calls }) => calls), ...alsoBack.calls])];
  const stayed = results.filter(({ outcome }) => outcome !== 'back' && !isWorthAnotherTry(outcome));
  const leftThere = { files: stayed.map(({ path }) => path), calls: 'calls' in selection ? selection.calls : [...new Set(stayed.flatMap(({ calls }) => calls))] };
  for (const version of backFiles.length > 0 ? versions : []) {
    const state = await loadConversationState(version);
    if (state) await appendRawForState(state, [{ type: 'files:back', files: backFiles, calls: backCalls, by: id, ...(stayed.length > 0 ? { left: leftThere } : {}) }]);
  }
  const shown = await shownPaths(chat);
  return { id, files: results.map(({ path, outcome, beside }) => ({ path, shown: shown(path), outcome, ...(beside ? { beside: shown(beside) } : {}) })) };
}
