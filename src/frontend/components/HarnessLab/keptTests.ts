import { databaseOfThisPerson } from '@/frontend/utils/deviceDatabase';
import type { HarnessInput } from '@/shared/types/harness';

/** Tests somebody has not started yet, one for each step. They stay on this device until they are started or cleared. */
export async function keptTests() {
  const name = await databaseOfThisPerson('flujo-new-test');
  const keyOf = (step = '') => `${name}:${step}`;
  return {
    keyOf,
    read: (step?: string) => JSON.parse(window.localStorage.getItem(keyOf(step)) ?? 'null') as HarnessInput | null ?? undefined,
    write(step: string | undefined, test: HarnessInput | undefined) {
      if (test) window.localStorage.setItem(keyOf(step), JSON.stringify(test));
      else window.localStorage.removeItem(keyOf(step));
    },
  };
}

export type KeptTests = Awaited<ReturnType<typeof keptTests>>;
