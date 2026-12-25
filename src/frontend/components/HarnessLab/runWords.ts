import type { StatusState } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { HarnessRunRow, HarnessRunView } from '@/shared/types/harness';

export const percent = (value: number) => `${Math.round(value * 100)}%`;

export function runState({ status, paused }: Pick<HarnessRunRow, 'status' | 'paused'>): { state: StatusState; label: TranslationKey } {
  switch (status) {
    case 'pending':
      if (!paused) return { state: 'working', label: 'harness.state.working' };
      return paused === 'person' ? { state: 'paused', label: 'harness.state.paused' } : { state: 'needs-you', label: 'harness.state.needsYou' };
    case 'cancelled': return { state: 'paused', label: 'harness.state.cancelled' };
    case 'failed': return { state: 'failed', label: 'harness.state.failed' };
    case 'completed': return { state: 'done', label: 'harness.state.completed' };
  }
}

export function useVersionName(run: HarnessRunView) {
  const { t } = useI18n();
  return (id: string) => id === 'baseline' ? t('harness.now') : id === run.selectedId ? t('harness.better')
    : t('harness.try', { number: run.candidates.findIndex(candidate => candidate.id === id) });
}
