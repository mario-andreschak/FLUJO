import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { nameOfApp, type AppConfig } from './appFacts';
import type { AppsStore } from './appsStore';

export function useAppDeletion({ nameOnceSaved, ...page }: Pick<Parameters<typeof useDeletion<AppConfig>>[0], 'save' | 'reload' | 'onDelete' | 'onBack'> & Pick<AppsStore, 'nameOnceSaved'>) {
  const { t, tp } = useI18n();
  return useDeletion<AppConfig>({
    ...page,
    idOf: ({ name }) => name,
    nameOf: nameOfApp,
    kinds: ['app'],
    kindOf: () => 'app',
    idNow: nameOnceSaved,
    countText: count => tp('agents.package.servers', count),
    severalText: count => tp('apps.deletedSeveral', count),
    failedText: t('apps.deleteFailed'),
  });
}
