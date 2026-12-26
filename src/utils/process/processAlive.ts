/** Whether a signal could reach it. FLUJO may not signal every process, and only a missing one counts as ended. */
function answers(id: number): boolean {
  try {
    process.kill(id, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * Whether a process has this number now. It says nothing about who had the number when a mark was made: ask
 * isRuntimeProcessIdentityAlive about a mark.
 */
export const processAlive = (pid: unknown): boolean => Number.isSafeInteger(pid) && (pid as number) > 0 && answers(pid as number);

/** Whether a process group still has a member. */
export const processGroupAlive = (pgid: number): boolean => answers(-pgid);
