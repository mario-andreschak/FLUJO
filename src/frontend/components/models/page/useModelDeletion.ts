import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import { nameOfModel } from './modelOrder';

export function useModelDeletion(page: Pick<Parameters<typeof useDeletion<Model>>[0], 'save' | 'reload' | 'onDelete' | 'onBack'>) {
  const { t, tp } = useI18n();
  return useDeletion<Model>({
    ...page, idOf: ({ id }) => id, nameOf: nameOfModel, kinds: ['ai'], kindOf: () => 'ai',
    countText: count => tp('agents.package.models', count), severalText: count => tp('aiModels.deletedSeveral', count), failedText: t('models.deleteFailed'),
  });
}
