import type { TranslationKey } from '@/frontend/i18n/messages';

/** The names of effort and thinking levels. A level without one is shown as the provider writes it. */
export const MODEL_LEVEL_LABELS: Record<string, TranslationKey> = {
  off: 'models.modal.level.off',
  none: 'models.modal.level.none',
  minimal: 'models.modal.level.minimal',
  low: 'models.modal.level.low',
  medium: 'models.modal.level.medium',
  high: 'models.modal.level.high',
  xhigh: 'models.modal.level.xhigh',
  max: 'models.modal.level.max',
  ultra: 'models.modal.level.ultra',
};
