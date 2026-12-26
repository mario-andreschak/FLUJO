import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { BroughtBackFile } from '@/shared/types/earlierFiles';

/** What did not simply come back, a sentence for each file. */
export function backWords(files: readonly BroughtBackFile[], t: ReturnType<typeof useI18n>['t']): string[] {
  return files.flatMap(({ shown, outcome, beside = '' }) => outcome === 'back' ? [] : [t(`files.back.${outcome}`, { file: shown, beside })]);
}
