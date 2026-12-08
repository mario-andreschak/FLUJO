/**
 * True for the second or third click of a double or triple click. People double-click buttons out
 * of habit; for a button that creates or deletes something, only the first click counts. The later
 * clicks may also land on a different row that moved under the pointer after the first one.
 * Keyboard and assistive-technology activation reports 0 and always counts.
 */
export function isRepeatClick(event: { detail?: number } | null | undefined): boolean {
  return (event?.detail ?? 0) > 1;
}
