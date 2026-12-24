import { useDeletion, type DeletedAnswer } from '@/frontend/components/trash/useDeletion';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { modelService } from '@/frontend/services/model';
import type { Model } from '@/shared/types/model';
import { nameOfModel } from './modelOrder';

const deleteOne = async (id: string) => {
  const { success, deleted, error = '' } = await modelService.deleteModel(id);
  return success ? { deleted } : { error };
};

export function useModelDeletion(page: Pick<Parameters<typeof useDeletion<Model>>[0], 'save' | 'reload' | 'onBack'>) {
  const { t, tp, formatList } = useI18n();
  const severalText = (summaries: readonly DeletedAnswer[]) => {
    const agents = [...new Set(summaries.flatMap(({ needsReplacementNames = [] }) => needsReplacementNames))];
    return [
      tp('aiModels.deletedSeveral', summaries.length, { count: summaries.length }),
      ...(agents.length ? [tp('trash.needsReplacement', agents.length, { names: formatList(agents) })] : []),
    ].join(' ');
  };
  return useDeletion<Model>({ ...page, idOf: ({ id }) => id, nameOf: nameOfModel, deleteOne, severalText, failedText: t('models.deleteFailed') });
}
