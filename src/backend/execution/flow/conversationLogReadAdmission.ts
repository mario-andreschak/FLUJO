import { getHeapStatistics } from 'node:v8';
import { onePerProcessor, waitingLine } from '@/utils/waitingLine';

/** How many histories a listing prepares at once; the line below decides how many of them are read. */
export const CONVERSATION_LOG_READ_CONCURRENCY = onePerProcessor();
/** UTF-16 text (2x) plus parsed objects and projection; measured well below this. */
const ROOM_FACTOR = 6;

const line = waitingLine('conversation history: reading', {
  room: () => {
    const heap = getHeapStatistics();
    return heap.heap_size_limit - heap.used_heap_size - 64 * 1024 * 1024;
  },
});

/** Reads one history when it is its turn. A read within another one shares its place and counts its own memory. */
export function withConversationLogReadAdmission<T>(size: number, task: () => Promise<T>): Promise<T> {
  return line.run(task, { size: size * ROOM_FACTOR + 128 * 1024 });
}

export function getConversationLogReadAdmission() {
  const { working, used } = line.state;
  return { active: working, bytes: used };
}
