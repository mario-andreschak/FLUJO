import type { LeftOut } from '@/shared/types/backup';

const sameEntry = (left: LeftOut, right: LeftOut) =>
  left.selection === right.selection && left.name === right.name && left.chat === right.chat && left.reason === right.reason;

/** What a backup does not hold or did not bring back. Whoever goes on after an interruption finds the same things again. */
export class LeftOutList {
  entries: LeftOut[];

  constructor(before: readonly LeftOut[] = []) {
    this.entries = before.filter(({ reason }) => reason !== 'agent-memory');
  }

  add(entry: LeftOut): void {
    if (!this.entries.some(known => sameEntry(known, entry))) this.entries.push(entry);
  }

  /** An earlier try left it out, and now it is there. */
  forget(selection: string, name: string, chat?: string): void {
    this.entries = this.entries.filter(entry => entry.selection !== selection || entry.name !== name || entry.chat !== chat);
  }

  /** These chats have a backup of their own, so they are counted and not named. */
  addAgentMemoryChats(count: number): void {
    if (count === 0) return;
    const known = this.entries.find(({ reason }) => reason === 'agent-memory');
    if (known) known.count = (known.count ?? 0) + count;
    else this.entries.push({ selection: 'chatHistory', name: '', reason: 'agent-memory', count });
  }

  failedSelections(): Set<string> {
    return new Set(this.entries.filter(({ reason }) => reason !== 'agent-memory').map(({ selection }) => selection));
  }
}
