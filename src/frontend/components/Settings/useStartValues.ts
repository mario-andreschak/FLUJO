import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { RuntimeEnvironmentName, StartNews, ValueProblem } from '@/shared/runtimeEnvironment';

export const START_VALUES = '/api/runtime-environment';
const TOPICS: readonly ChangeTopic[] = ['versions'];

export interface StartValues {
  configured: Partial<Record<string, string>>;
  active: Partial<Record<string, string>>;
  file: string;
  isWindows: boolean;
  start: StartNews;
}

/** What was chosen for the start of FLUJO, and how the last start took it. */
export const useStartValues = (isWanted = true) => useReading<StartValues>(isWanted ? START_VALUES : null, request, TOPICS);

/** Says what is wrong with a value, before it is saved. */
export function useValueWords() {
  const { t } = useI18n();
  return useCallback((problem: ValueProblem | undefined) => problem && t(`problem.start-${problem}`), [t]);
}

export const saveStartValue = (name: RuntimeEnvironmentName, value: string) =>
  request(START_VALUES, 'PATCH', { name, value, page: window.location.origin });
