import { getHeapStatistics } from 'node:v8';
import { onePerProcessor, waitingLine } from '@/utils/waitingLine';

/** How many histories a listing prepares at once; the line below decides how many of them are read. */
export const CONVERSATION_LOG_READ_CONCURRENCY = onePerProcessor();
/** UTF-16 text (2x) plus parsed objects and projection; measured well below this. */
const ROOM_FACTOR = 6;

/** What a run has to find free before it begins (runAdmission). */
const FREE_FOR_RUNS = 0.2;

function roomLeft(kept = 0): number {
  const heap = getHeapStatistics();
  return heap.heap_size_limit * (1 - kept) - heap.used_heap_size - 64 * 1024 * 1024;
}

const line = waitingLine('conversation history: reading', { room: () => roomLeft() });

/** Reads one history when it is its turn. A read within another one shares its place and counts its own memory. */
export function withConversationLogReadAdmission<T>(size: number, task: () => Promise<T>): Promise<T> {
  return line.run(task, { size: size * ROOM_FACTOR + 128 * 1024 });
}

/** Whether a history of this size can be read before anybody needs it, without holding up a run. */
export const hasRoomToReadAhead = (size: number): boolean => size * ROOM_FACTOR < roomLeft(FREE_FOR_RUNS);

export function getConversationLogReadAdmission() {
  const { working, used } = line.state;
  return { active: working, bytes: used };
}
