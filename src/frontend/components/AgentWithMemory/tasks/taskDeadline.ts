/** A task is due at the end of its day. */
export const taskDeadlineFromInput = (value: string): number | null => (
  value ? new Date(`${value}T23:59:59`).getTime() : null
);
