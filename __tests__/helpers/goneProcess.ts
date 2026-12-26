import type { RunOwner } from '@/shared/types/execution/events';

/** The process of a FLUJO that is not there any more. A test that starts FLUJO again gives each of its lives another one. */
export const goneProcess = (life: number): RunOwner => ({
  pid: 2 ** 30 + life, processInstanceId: `00000000-0000-4000-8000-${String(life).padStart(12, '0')}`,
});
