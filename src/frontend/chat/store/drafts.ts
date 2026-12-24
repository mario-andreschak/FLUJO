import partition from 'lodash/partition';
import { v4 as uuid } from 'uuid';
import type { FileReference } from '@/shared/types/chatPage';
import { detailOf, type Asking } from './asking';
import type { Core } from './core';
import { isEmptyDraft, type DeviceStorage } from './deviceStorage';
import type { ChatDraft, DraftFile } from './state';
import type { Uploads } from './uploads';

export type DraftChange = Partial<Pick<ChatDraft, 'text' | 'mentions' | 'files' | 'skills' | 'setup'>>;

/** Two texts that are both wanted: nothing the person wrote is overwritten. */
export function joinTexts(...texts: string[]): string {
  return texts.filter(Boolean).join('\n\n');
}

interface Options {
  core: Core;
  device: DeviceStorage;
  asking: Asking;
  uploads: Uploads;
}

/** What stands in the message boxes. Every change goes to this device at once, one write at a time. */
export function createDrafts({ core, device, asking, uploads }: Options) {
  const drafts = new Map<string, ChatDraft>();
  const writing = new Set<string>();
  const unsaved = new Set<string>();
  let savedOnesAreRead = false;

  const keep = (draft: ChatDraft) => {
    drafts.set(draft.chat, draft);
    core.setLocal({ drafts: new Map([...drafts].filter(([, kept]) => !isEmptyDraft(kept))) });
  };

  const write = (chat: string) => {
    unsaved.delete(chat);
    return device.putDraft(drafts.get(chat)!, uploads.bytes);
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

  const later = (chat: string) => Math.max(Date.now(), (drafts.get(chat)?.updatedAt ?? 0) + 1);

  const change = (chat: string, next: DraftChange) => {
    keep({ chat, text: '', files: [], ...drafts.get(chat), ...next, updatedAt: later(chat) });
    void save(chat);
  };

  return {
    get: (chat: string) => drafts.get(chat),
    change,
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
    /** This device may have something else for this box. */
    saveAgain(chat: string) {
      if (drafts.has(chat)) change(chat, {});
    },
    /** The text goes out as a message, and the device keeps it there from now on. Returns the time of the message. */
    empty(chat: string): number {
      const at = later(chat);
      unsaved.delete(chat);
      keep({ chat, text: '', files: [], updatedAt: at });
      return at;
    },
    /** What was in the boxes last time. Something typed before it was read stands behind it. */
    takeSaved(saved: readonly ChatDraft[]) {
      savedOnesAreRead = true;
      for (const draft of saved) {
        const typed = drafts.get(draft.chat);
        if (typed) {
          change(draft.chat, {
            text: joinTexts(draft.text, typed.text),
            mentions: { ...draft.mentions, ...typed.mentions },
            files: [...draft.files, ...typed.files],
            skills: typed.skills ?? draft.skills,
            setup: typed.setup ?? draft.setup,
          });
        } else keep(draft);
        for (const file of draft.files) uploads.bring(file).catch(() => undefined);
      }
      for (const chat of unsaved) void save(chat);
    },
    /** Another window changed a draft: the newest one counts. */
    takeNews(draft: ChatDraft) {
      if (draft.updatedAt > (drafts.get(draft.chat)?.updatedAt ?? 0)) keep(draft);
    },
    /** Writes what is not on the device yet, without waiting for a write under way. */
    flush() {
      if (!savedOnesAreRead) return;
      for (const chat of [...unsaved]) write(chat).catch(() => unsaved.add(chat));
    },
  };
}

export type Drafts = ReturnType<typeof createDrafts>;
