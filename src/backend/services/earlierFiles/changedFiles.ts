import { setImmediate as nextTurn } from 'node:timers/promises';
import { appendRawForState, withLoggedMessages } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import type { BroughtBackFiles, FileChange, FileChanges, FileStep } from '@/shared/types/earlierFiles';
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
  return {
    files: files.map((file): FileChange => ({ ...file, shown: shown(file.path), ...(file.from ? { from: shown(file.from) } : {}) }))
      .sort((left, right) => right.at - left.at || left.shown.localeCompare(right.shown)),
    asBefore: asBefore.map(file => ({ ...file, shown: shown(file.path) })), isElsewhere, goesOn,
    isForgotten: chat !== undefined && files.length + asBefore.length === 0 && await namesChanges(chat),
  };
}

/** The same with how many lines came and went, as far as that is known soon. */
export async function countedFiles(selection: Selection): Promise<FileChanges> {
  const changes = await changedFiles(selection);
  await countLines(selection, changes.files.filter(({ kind }) => kind !== 'moved'));
  return changes;
}

/** What each step made of one file, the newest first. */
export async function stepsOfFile(selection: Selection, file: string): Promise<FileStep[]> {
  const [steps, shown] = await Promise.all([askEarlierFiles('steps', { selection, file }), shownPaths(chatOf(selection))]);
  return steps.map(({ call, at, kind, from, isBack, node, was, now }) => ({
    id: call, at, kind, isBack, ...(from ? { from: shown(from) } : {}), ...(node ? { node } : {}), ...lineDifferences(was, now),
  }));
}

/** How a file differs from before all the chosen calls. */
export async function differencesOf(selection: Selection, files: string[]): Promise<Map<string, LineDifferences>> {
  const texts = await askEarlierFiles('texts', { selection, files });
  return new Map(texts.map(({ path, was, now }) => [path, lineDifferences(was, now)]));
}

interface WayBack {
  paths?: string[];
  chat?: string;
  call?: CallFacts;
  /** The way back these files were held at before. */
  again?: number;
}

/** Brings files back, all of the choice or some. A chat shows in its talk that they are back, in each version the choice is about. */
export async function bringBackFiles(selection: Selection, { paths, chat, call = {}, again }: WayBack): Promise<BroughtBackFiles> {
  const versions = chat ? versionsOf(selection) : [];
  await Promise.all(versions.map(takeOverChat));
  const { call: id, results } = await askEarlierFiles('bringBack', { selection, paths, again, call: { ...call, ...(chat ? { chat, conversation: chat } : {}) } });
  const isTold = new Set(results.map(({ path }) => path));
  results.push(...paths?.filter(path => !isTold.has(path)).map(path => ({ path, outcome: 'notKept' as const, calls: [] })) ?? []);
  const back = results.filter(({ outcome }) => outcome === 'back');
  for (const version of back.length > 0 ? versions : []) {
    const state = await loadConversationState(version);
    if (state) await appendRawForState(state, [{ type: 'files:back', files: back.map(({ path }) => path), calls: [...new Set(back.flatMap(({ calls }) => calls))], by: id }]);
  }
  const shown = await shownPaths(chat);
  return { id, files: results.map(({ path, outcome, beside }) => ({ path, shown: shown(path), outcome, ...(beside ? { beside: shown(beside) } : {}) })) };
}
