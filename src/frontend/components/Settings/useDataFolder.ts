import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { request, RequestError } from '@/frontend/utils/request';
import type { TranslationKey } from '@/frontend/i18n';
import type { ChangeTopic } from '@/shared/types/changes';
import type { DataFolderNews, HowFolder, WhyNotThere } from '@/shared/types/dataFolder';

const ADDRESS = '/api/data-folder';
const TOPICS: readonly ChangeTopic[] = ['versions'];

export const PROBLEMS: Readonly<Record<WhyNotThere, TranslationKey>> = {
  invalid: 'dataFolder.problem.invalid',
  gone: 'dataFolder.problem.gone',
  same: 'dataFolder.problem.same',
  inside: 'dataFolder.problem.inside',
  noRights: 'dataFolder.problem.noRights',
  full: 'dataFolder.problem.full',
  failed: 'dataFolder.problem.failed',
};

type Wish = { folder: string; how: HowFolder } | { action: 'open' | 'stop' | 'known' };

/** Where the data lies, and what the person can do with that folder. */
export function useDataFolder(isWanted = true) {
  const reading = useReading<DataFolderNews>(isWanted ? ADDRESS : null, request, TOPICS);
  const { show } = reading;
  const act = useCallback(async (wish: Wish) => show(await request<DataFolderNews>(ADDRESS, 'POST', wish)), [show]);
  return { reading, act };
}

export const lookedAt = (folder: string) => `${ADDRESS}?look=${encodeURIComponent(folder)}`;

/** Says why FLUJO did not go to another folder. */
export function useFolderWords(): (cause: unknown) => string {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  return useCallback((cause) => {
    const words = cause instanceof RequestError ? PROBLEMS[cause.message as WhyNotThere] : undefined;
    return words ? t(words) : wordsOf(cause);
  }, [t, wordsOf]);
}
