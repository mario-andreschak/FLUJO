/**
 * Times for the messages one model turn records (#1758). Each message gets
 * the moment it was recorded; when the clock has not moved since the previous
 * message it gets one millisecond more, so sorting by time keeps the order in
 * which the messages were recorded.
 */
export function createRecordedAt(now: () => number = () => Date.now()): () => number {
  let last = Number.NEGATIVE_INFINITY;
  return () => {
    last = Math.max(now(), last + 1);
    return last;
  };
}
