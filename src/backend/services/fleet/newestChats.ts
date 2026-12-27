import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { inShortTurns } from '@/utils/shortTurn';

interface ChatSource {
  ids(): Iterable<string>;
  get(id: string): ConversationSummary | undefined;
}

interface Ranked {
  summary: ConversationSummary;
  order: number;
}

const strength = (left: Ranked, right: Ranked) =>
  left.summary.updatedAt - right.summary.updatedAt || right.order - left.order;

function keep(heap: Ranked[], candidate: Ranked, limit: number): void {
  if (limit === 0) return;
  if (heap.length < limit) {
    heap.push(candidate);
    for (let at = heap.length - 1; at > 0;) {
      const parent = Math.floor((at - 1) / 2);
      if (strength(heap[parent], heap[at]) <= 0) break;
      [heap[parent], heap[at]] = [heap[at], heap[parent]];
      at = parent;
    }
    return;
  }
  if (strength(candidate, heap[0]) <= 0) return;
  heap[0] = candidate;
  for (let at = 0;;) {
    const left = at * 2 + 1;
    if (left >= heap.length) break;
    const right = left + 1;
    const weakest = right < heap.length && strength(heap[right], heap[left]) < 0 ? right : left;
    if (strength(heap[at], heap[weakest]) <= 0) break;
    [heap[at], heap[weakest]] = [heap[weakest], heap[at]];
    at = weakest;
  }
}

export async function newestChats(
  chats: ChatSource,
  limit: number,
): Promise<{ summaries: ConversationSummary[]; total: number }> {
  const heap: Ranked[] = [];
  let total = 0;
  await inShortTurns(chats.ids(), (id, order) => {
    const summary = chats.get(id);
    if (!summary || summary.personaOwned) return;
    total += 1;
    keep(heap, { summary, order }, limit);
  });
  const summaries = heap
    .sort((left, right) => right.summary.updatedAt - left.summary.updatedAt || left.order - right.order)
    .map(({ summary }) => summary);
  return { summaries, total };
}
