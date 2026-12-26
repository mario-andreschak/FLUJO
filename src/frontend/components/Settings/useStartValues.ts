import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { useReading } from '@/frontend/hooks/useReading';
import { request, RequestError } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { RuntimeEnvironmentName, StartNews, ValueProblem } from '@/shared/runtimeEnvironment';

export const START_VALUES = '/api/runtime-environment';
const WORDS: Readonly<Record<ValueProblem | 'unusableForAppViews' | 'set-by-administrator', TranslationKey>> = {
  invalid: 'settings.value.invalid',
  taken: 'settings.value.taken',
  notAllowed: 'settings.value.notAllowed',
  address: 'settings.value.address',
  addresses: 'settings.value.addresses',
  folder: 'settings.value.folder',
  folders: 'settings.value.folders',
  file: 'settings.value.file',
  reach: 'settings.value.reach',
  zeroOrOne: 'settings.value.zeroOrOne',
  nodeOptions: 'settings.value.nodeOptions',
  unusableForAppViews: 'settings.value.unusableForAppViews',
  'set-by-administrator': 'settings.setByAdministrator',
};
const TOPICS: readonly ChangeTopic[] = ['versions'];

export interface StartValues {
  configured: Partial<Record<string, string>>;
  active: Partial<Record<string, string>>;
  file: string;
  isWindows: boolean;
  start: StartNews;
}

export const USUAL_START: StartValues = {
  configured: {},
  active: {},
  file: '',
  isWindows: false,
  start: { port: '4200', folder: '', usualFolder: '', given: [], leftOut: [], waiting: [] },
};

/** What was chosen for the start of FLUJO, and how the last start took it. */
export const useStartValues = (isWanted = true) => useReading<StartValues>(isWanted ? START_VALUES : null, request, TOPICS);

/** Says what is wrong with a value, in the field and after FLUJO said no. */
export function useValueWords() {
  const { t } = useI18n();
  return useCallback((problem: ValueProblem | undefined) => problem && t(WORDS[problem]), [t]);
}

export function useSaveStartValue(): (name: RuntimeEnvironmentName, value: string) => Promise<void> {
  const { t } = useI18n();
  return useCallback(async (name, value) => {
    try {
      await request(START_VALUES, 'PATCH', { name, value, page: window.location.origin });
    } catch (cause) {
      const words = cause instanceof RequestError ? WORDS[cause.message as keyof typeof WORDS] : undefined;
      throw words ? new RequestError(t(words), 400) : cause;
    }
  }, [t]);
}
