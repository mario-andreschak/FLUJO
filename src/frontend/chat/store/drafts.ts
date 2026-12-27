import partition from 'lodash/partition';
import uniqBy from 'lodash/uniqBy';
import { v4 as uuid } from 'uuid';
import type { FileReference } from '@/shared/types/chatPage';
import { detailOf, type Asking } from './asking';
import type { Core } from './core';
import type { DeviceStorage, LeftDrafts } from './deviceStorage';
import { withNames, withWords } from './mentions';
import { isDraftRevisionIncluded, isEmptyDraft, type ChatDraft, type DraftFile, type WrittenBefore } from './state';
import type { Uploads } from './uploads';

export type DraftChange = Partial<Pick<ChatDraft, 'text' | 'mentions' | 'files' | 'skills' | 'setup' | 'typed'>>;

const gap = '\n\n';
const joinTexts = (...texts: string[]) => texts.filter(Boolean).join(gap);
const wordsOf = (draft: ChatDraft | undefined) => withWords(draft?.text ?? '', draft?.mentions);
const withCommands = (draft: ChatDraft) => joinTexts(...draft.commands ?? [], wordsOf(draft));

interface Options {
  core: Core;
  device: DeviceStorage;
  asking: Asking;
  uploads: Uploads;
}

/** What stands in the message boxes. Every change goes to this device at once, one write at a time. */
export function createDrafts({ core, device, asking, uploads }: Options) {
  const drafts = new Map<string, ChatDraft>();
  const writer = uuid();
  const writing = new Set<string>();
  const unsaved = new Set<string>();
  const beingWritten = new Set<ChatDraft>();
  const heardBeforeReading: ChatDraft[] = [];
  let savedOnesAreRead = false;
  let hasLeft = false;

  const keep = (draft: ChatDraft) => {
    drafts.set(draft.chat, draft);
    core.setLocal({ drafts: new Map([...drafts].filter(([, kept]) => !isEmptyDraft(kept))) });
  };

  const leaveUnwritten = () => {
    const unwritten = [...drafts.values()].filter(draft => !isEmptyDraft(draft) && (unsaved.has(draft.chat) || beingWritten.has(draft)));
    hasLeft = unwritten.length > 0;
    device.leaveDrafts(hasLeft ? { drafts: unwritten, beforeReading: !savedOnesAreRead } : undefined);
  };

  const write = async (chat: string) => {
    const draft = drafts.get(chat)!;
    unsaved.delete(chat);
    beingWritten.add(draft);
    try {
      await device.putDraft(draft, uploads.bytes);
    } catch (error) {
      unsaved.add(chat);
      throw error;
    } finally {
      beingWritten.delete(draft);
      if (hasLeft) leaveUnwritten();
    }
  };

  const save = async (chat: string) => {
    unsaved.add(chat);
    if (writing.has(chat) || !savedOnesAreRead) return;
    writing.add(chat);
    while (unsaved.has(chat)) {
      await asking.until(() => write(chat), {
        isFinal: () => false,
        onTrouble: error => core.setProblem('draft', chat, error && !isEmptyDraft(drafts.get(chat)!)
          ? { key: 'chat.draft.notSaved', detail: detailOf(error) }
          : undefined),
      });
    }
    writing.delete(chat);
  };

  const isNewerThan = (draft: ChatDraft, other: ChatDraft | undefined) => draft.updatedAt > (other?.updatedAt ?? 0);

  const later = (chat: string) => Math.max(Date.now(), (drafts.get(chat)?.updatedAt ?? 0) + 1);

  const change = (chat: string, next: Partial<ChatDraft>) => {
    keep({ chat, text: '', files: [], ...drafts.get(chat), ...next, updatedAt: later(chat), revision: writer });
    void save(chat);
  };

  /** Both are wanted: nothing the person wrote is overwritten. */
  const putInFront = (chat: string, written: WrittenBefore): WrittenBefore => {
    const { words, files = [], skills = [], setup, typed } = written;
    const draft = drafts.get(chat);
    const knownSkills = new Set(draft?.skills?.map(skill => skill.key));
    change(chat, {
      ...withNames(joinTexts(words, wordsOf(draft))),
      files: [...files, ...draft?.files ?? []],
      skills: uniqBy([...skills, ...draft?.skills ?? []], 'key'),
      setup: setup || draft?.setup ? { ...setup, ...draft?.setup } : undefined,
      typed: draft?.typed ?? typed,
    });
    for (const file of files) uploads.bring(file).catch(() => undefined);
    return { ...written, skills: skills.filter(skill => !knownSkills.has(skill.key)) };
  };

  /** This text, these files and these skills belong somewhere else after all. What the person changed since then stays. */
  const takeFromFront = (chat: string, { words, files = [], skills = [] }: WrittenBefore) => {
    const draft = drafts.get(chat);
    const { text } = withNames(words);
    if (!draft || (text && !`${draft.text}${gap}`.startsWith(`${text}${gap}`))) return;
    const taken = new Set(files.map(file => file.id));
    const takenSkills = new Set(skills.map(skill => skill.key));
    change(chat, {
      text: text ? draft.text.slice(text.length + gap.length) : draft.text,
      files: draft.files.filter(file => !taken.has(file.id)),
      skills: draft.skills?.filter(skill => !takenSkills.has(skill.key)),
    });
  };

  return {
    change,
    putInFront,
    takeFromFront,
    isTrying: (chat: string) => Boolean(drafts.get(chat)?.commands?.length),
    /** What the person wrote in one box goes to another one, with the commands that were being tried. */
    move(from: string, to: string) {
      const draft = drafts.get(from);
      if (!draft || isEmptyDraft(draft)) return;
      putInFront(to, { files: draft.files, skills: draft.skills, words: withCommands(draft) });
      change(from, { text: '', files: [], skills: undefined, setup: undefined, commands: undefined });
    },
    /**
     * The text of a command leaves the box while the command is tried. When it did nothing, or this page ended
     * meanwhile, it stands there again, in front of what was typed since. Another window that was opened meanwhile takes
     * it for one whose page ended.
     */
    async tryCommand(chat: string, words: string, work: () => Promise<boolean>) {
      change(chat, { text: '', commands: [...drafts.get(chat)?.commands ?? [], words] });
      core.publish();
      let isDone = false;
      try {
        isDone = await work();
      } finally {
        const { commands = [] } = drafts.get(chat)!;
        const isInText = !commands.includes(words);
        if (!isInText) change(chat, { commands: commands.filter(command => command !== words) });
        if (isDone && isInText) takeFromFront(chat, { words });
        if (!isDone && !isInText) putInFront(chat, { words });
        core.publish();
      }
    },
    addFiles(chat: string, added: readonly File[]): DraftFile[] {
      const described = added.map(file => ({ id: uuid(), name: file.name, size: file.size, type: file.type }));
      described.forEach((file, index) => uploads.take(file, added[index]));
      change(chat, { files: [...drafts.get(chat)?.files ?? [], ...described] });
      return described;
    },
    removeFile(chat: string, fileId: string) {
      const [taken, files] = partition(drafts.get(chat)?.files, file => file.id === fileId);
      if (!taken.length) return;
      uploads.drop(taken);
      change(chat, { files });
    },
    uploadAgain(chat: string, fileId: string) {
      const file = drafts.get(chat)?.files.find(({ id }) => id === fileId);
      if (file) uploads.bring(file).catch(() => undefined);
    },
    /** The server has the file now. */
    fileArrived(fileId: string, reference: FileReference) {
      const draft = [...drafts.values()].find(({ files }) => files.some(file => file.id === fileId));
      if (!draft) return;
      change(draft.chat, { files: draft.files.map(file => file.id === fileId ? { ...file, reference } : file) });
    },
    /** This device may have something else for this chat. */
    saveAgain(chat: string) {
      for (const box of drafts.keys()) if (box === chat || box.startsWith(`${chat}/`)) change(box, {});
    },
    /** What was typed into cards that nobody can answer any more. */
    forgetTyped(isOver: (box: string) => boolean) {
      for (const [box, { typed }] of drafts) if (typed !== undefined && isOver(box)) change(box, { typed: undefined });
    },
    /** The text goes out as a message, and the device keeps it there from now on. */
    empty(chat: string) {
      const draft = drafts.get(chat);
      const createdAt = later(chat);
      const revision = draft ? { chat, updatedAt: draft.updatedAt, revision: draft.revision } : undefined;
      const commands = draft?.commands;
      unsaved.delete(chat);
      keep({ chat, text: '', files: [], commands, updatedAt: revision?.updatedAt ?? createdAt, revision: revision?.revision ?? writer });
      if (hasLeft) leaveUnwritten();
      if (commands?.length) change(chat, {});
      return { createdAt, revision };
    },
    /**
     * What was in the boxes last time, or what another window wrote into them meanwhile. Something typed here before
     * it was read stands behind it, and so does what an earlier page left that ended before it was read there.
     */
    takeSaved(saved: readonly ChatDraft[], left: readonly LeftDrafts[]) {
      const [unread, known] = partition(left, ({ beforeReading }) => beforeReading)
        .map(pages => pages.flatMap(page => page.drafts));
      for (const draft of unread) putInFront(draft.chat, { ...draft, words: withCommands(draft) });
      savedOnesAreRead = true;
      heardBeforeReading.push(...known);
      const newest = new Map(saved.map(draft => [draft.chat, draft]));
      for (const draft of heardBeforeReading.splice(0)) {
        const current = newest.get(draft.chat);
        if (isNewerThan(draft, current) && !isEmptyDraft(draft)
          || current !== undefined && isEmptyDraft(draft) && isDraftRevisionIncluded(current, draft)) newest.set(draft.chat, draft);
      }
      for (const draft of newest.values()) {
        const { chat } = draft;
        if (draft.commands?.length || drafts.has(chat)) putInFront(chat, { ...draft, words: withCommands(draft) });
        else {
          keep(draft);
          if (known.includes(draft)) unsaved.add(chat);
          for (const file of draft.files) uploads.bring(file).catch(() => undefined);
        }
      }
      for (const chat of unsaved) void save(chat);
    },
    /** Another window changed a draft: the newest one counts, or the exact draft sent in that window is cleared. */
    takeNews(draft: ChatDraft) {
      if (!savedOnesAreRead) heardBeforeReading.push(draft);
      else {
        const current = drafts.get(draft.chat);
        if (isNewerThan(draft, current) && !isEmptyDraft(draft)
          || current !== undefined && isEmptyDraft(draft) && isDraftRevisionIncluded(current, draft)) keep(draft);
      }
    },
    /**
     * The page may go away: what is not on the device yet is written without waiting for a write under way. A write that
     * is cut off, or that this page cannot begin yet, is left for the next page.
     */
    flush() {
      leaveUnwritten();
      if (!savedOnesAreRead) return;
      for (const chat of [...unsaved]) write(chat).catch(() => undefined);
    },
  };
}

export type Drafts = ReturnType<typeof createDrafts>;
