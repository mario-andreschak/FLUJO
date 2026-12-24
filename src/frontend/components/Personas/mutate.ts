import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonaWorkItemControlResult } from '@/frontend/services/personas';

/** Runs a change of the Persona, loads it again and says how it went. */
export type PersonaMutate = <T>(action: () => Promise<T>, success?: string | ((result: T) => string)) => Promise<boolean>;

/** A Task of a paused goal is saved but not started, and the answer then has no admission. */
export const startedAgain = (t: ReturnType<typeof useI18n>['t']) => ({ admission }: PersonaWorkItemControlResult) => (
  t(admission ? 'personas.tasks.restarted' : 'personas.tasks.waitsForGoal')
);
