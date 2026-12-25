import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import { nameOfApp, type AppConfig } from './appFacts';
import type { AppsStore } from './appsStore';

export function useAppDeletion({ nameOnceSaved, ...page }: Pick<Parameters<typeof useDeletion<AppConfig>>[0], 'save' | 'reload' | 'onBack'> & Pick<AppsStore, 'nameOnceSaved'>) {
  const { t, tp } = useI18n();
  return useDeletion<AppConfig>({
    ...page,
    idOf: ({ name }) => name,
    nameOf: nameOfApp,
    deleteOne: async name => {
      const answer = await mcpService.deleteServerConfig(await nameOnceSaved(name));
      return answer.status === 'failed' ? { error: answer.error } : { deleted: answer.deleted };
    },
    severalText: ({ length }) => tp('apps.deletedSeveral', length, { count: length }),
    failedText: t('apps.deleteFailed'),
  });
}
