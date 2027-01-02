import type { TranslationKey } from '@/frontend/i18n';
import { reasonOf } from '@/frontend/utils/request';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { FolderWork } from './state';

type Folder = NonNullable<ChatSetup['folder']>;

/** What was begun last for a box. Only that may still change its folder. */
interface Newest {
  isBusy: boolean;
  /** What waits for the folder. */
  onChosen?: (folder: Folder | undefined) => void;
}

/**
 * Git makes the folder a chat goes on in, which takes long for a large one. It belongs to the chat and not to the part
 * where it was chosen: it goes on when that part is closed, and what is sent meanwhile waits for it. Who chooses another
 * folder meanwhile gets that one.
 */
export function createFolderWork(show: (box: string, work: FolderWork | undefined) => void) {
  const newest = new Map<string, Newest>();
  const end = (box: string) => {
    newest.delete(box);
    show(box, undefined);
  };
  /** The box has its folder, made or chosen. */
  const chose = (box: string, folder: Folder | undefined) => {
    const before = newest.get(box);
    if (!before) return;
    end(box);
    before.onChosen?.(folder);
  };

  return {
    /** `take` puts the chat into the folder. Resolves with whether it did. */
    async prepare(box: string, work: () => Promise<Folder>, take: (folder: Folder) => void, failed: TranslationKey): Promise<boolean> {
      const mine: Newest = { isBusy: true };
      newest.set(box, mine);
      show(box, { isBusy: true });
      try {
        const folder = await work();
        if (newest.get(box) !== mine) return false;
        take(folder);
        chose(box, folder);
        return true;
      } catch (error) {
        if (newest.get(box) === mine) {
          newest.set(box, { isBusy: false });
          show(box, { isBusy: false, failed, reason: reasonOf(error) });
        }
        return false;
      }
    },
    /** `onChosen` hears which folder it is. Says whether there is one to wait for. */
    wait(box: string, onChosen: NonNullable<Newest['onChosen']>): boolean {
      const mine = newest.get(box);
      if (!mine?.isBusy) return false;
      mine.onChosen = onChosen;
      show(box, { isBusy: true, isAwaited: true });
      return true;
    },
    chose,
    /** The person read why there is no folder. */
    dismiss(box: string): void {
      if (newest.get(box)?.isBusy === false) end(box);
    },
  };
}

export type FolderWorks = ReturnType<typeof createFolderWork>;
