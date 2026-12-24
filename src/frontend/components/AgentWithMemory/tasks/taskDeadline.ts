/** Match the local calendar interpretation used when saving a Task date. */
export function taskDeadlineInputValue(timestamp: number): string {
  const date = new Date(timestamp);
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

/** A task is due at the end of its day. */
export const taskDeadlineFromInput = (value: string): number | null => (
  value ? new Date(`${value}T23:59:59`).getTime() : null
);
