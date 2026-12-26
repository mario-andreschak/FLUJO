import { conversationFileBytes } from '@/backend/execution/flow/conversationFiles';
import { runResourceFiles } from '@/backend/services/runResources';
import type { StoredZipMember } from '@/backend/utils/zip/zipReader';
import { assertSafeCollectionId } from '@/utils/storage/backend';
import { CHATS, CHAT_FILES } from './layout';

export function isSafeId(id: string): boolean {
  try { assertSafeCollectionId(id); return true; } catch { return false; }
}

export const chatIdsIn = (names: Iterable<string>): string[] => [...names]
  .filter(name => name.startsWith(CHATS) && name.endsWith('.json')).map(name => name.slice(CHATS.length, -'.json'.length)).filter(isSafeId);

/** How much of an entry is on the disk already, so that bringing it back takes no more room for that. */
async function bytesHere(wanted: readonly StoredZipMember[], filesOfChats: ReadonlyMap<string, readonly StoredZipMember[]>, signal?: AbortSignal) {
  const here = new Map<string, number>();
  for (const { name } of wanted) {
    signal?.throwIfAborted();
    const id = name.slice(CHATS.length, -'.json'.length);
    if (name.startsWith(CHATS) && isSafeId(id)) here.set(name, await conversationFileBytes(id));
  }
  for (const id of [...filesOfChats.keys()].filter(isSafeId)) {
    signal?.throwIfAborted();
    for (const { entry, file } of await runResourceFiles(id).catch(() => [])) if (file) here.set(`${CHAT_FILES}${id}/${entry.id}.dat`, entry.size);
  }
  return here;
}

/** Tells how far a restore is and what the rest takes on the disk. What came back before an interruption is done from the start. */
export async function leftToRestore(
  wanted: readonly { member: StoredZipMember; isBack: boolean }[],
  filesOfChats: ReadonlyMap<string, readonly StoredZipMember[]>,
  onProgress: (bytesDone: number, bytesTotal: number, roomToCome: number) => void = () => undefined,
  signal?: AbortSignal,
) {
  const sizeOf = (members: readonly { member: StoredZipMember }[]) => members.reduce((sum, { member: { size } }) => sum + size, 0);
  const total = sizeOf(wanted);
  let done = sizeOf(wanted.filter(({ isBack }) => isBack));
  const toCome = wanted.filter(({ isBack }) => !isBack).map(({ member }) => member);
  const here = await bytesHere(toCome, filesOfChats, signal);
  const roomFor = new Map(toCome.map(member => [member, Math.max(0, member.size - (here.get(member.name) ?? 0))]));
  let room = [...roomFor.values()].reduce((sum, bytes) => sum + bytes, 0);
  /** So many bytes of an entry were read. */
  const shown = (bytes: number) => onProgress(Math.min(done += bytes, total), total, room);
  shown(0);
  return {
    shown,
    /** The entry is through. `already` of its bytes were shown while it was read. */
    passed(member: StoredZipMember | undefined, already = 0) {
      if (!member || !roomFor.has(member)) return;
      room -= roomFor.get(member)!;
      roomFor.delete(member);
      shown(member.size - already);
    },
  };
}
