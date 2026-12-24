import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import { nameOfApp, type AppConfig } from './appFacts';

const deleteOne = async (name: string) => {
  const answer = await mcpService.deleteServerConfig(name);
  return answer.status === 'failed' ? { error: answer.error } : { deleted: answer.deleted };
};

export function useAppDeletion(page: Pick<Parameters<typeof useDeletion<AppConfig>>[0], 'save' | 'reload' | 'onBack'>) {
  const { t, tp } = useI18n();
  return useDeletion<AppConfig>({
    ...page,
    idOf: ({ name }) => name,
    nameOf: nameOfApp,
    deleteOne,
    severalText: ({ length }) => tp('apps.deletedSeveral', length, { count: length }),
    failedText: t('apps.deleteFailed'),
  });
}
