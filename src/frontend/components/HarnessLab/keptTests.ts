import isPlainObject from 'lodash/isPlainObject';
import { databaseOfThisPerson } from '@/frontend/utils/deviceDatabase';
import type { HarnessInput } from '@/shared/types/harness';

/** Tests somebody has not started yet, one for each step. They stay on this device until they are started or cleared. */
export async function keptTests() {
  const name = await databaseOfThisPerson('flujo-new-test');
  const keyOf = (step = '') => `${name}:${step}`;
  return {
    keyOf,
    /** What cannot be read, because something else wrote there, counts as nothing kept. */
    read(step?: string): Partial<HarnessInput> | undefined {
      try {
        const kept: unknown = JSON.parse(window.localStorage.getItem(keyOf(step)) ?? 'null');
        return isPlainObject(kept) ? kept as Partial<HarnessInput> : undefined;
      } catch {
        return undefined;
      }
    },
    write(step: string | undefined, test: HarnessInput | undefined) {
      if (test) window.localStorage.setItem(keyOf(step), JSON.stringify(test));
      else window.localStorage.removeItem(keyOf(step));
    },
  };
}

export type KeptTests = Awaited<ReturnType<typeof keptTests>>;
