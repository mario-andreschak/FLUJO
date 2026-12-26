import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import type { WhereUsedRef } from '@/utils/shared/whereUsed';

/** "12 tools · used by 3 agents · starts 1 automation" or "Used by 3 agents", as far as FLUJO knows. */
export function useAppLine() {
  const { t, tp, locale } = useI18n();
  return ({ toolCount, browserFetch }: Pick<AppStatus, 'toolCount' | 'browserFetch'> = {}, usedBy: readonly WhereUsedRef[] | undefined): string => {
    const automations = usedBy?.filter(({ kind }) => kind === 'automation').length ?? 0;
    const agents = (usedBy?.length ?? 0) - automations;
    const text = [
      ...(toolCount === undefined ? [] : [tp('apps.toolCount', toolCount, { count: toolCount })]),
      ...(agents ? [tp('apps.usedByAgents', agents, { count: agents })] : []),
      ...(automations ? [tp('apps.startsAutomations', automations, { count: automations })] : []),
      ...(usedBy?.length === 0 ? [t('apps.unused')] : []),
      ...(browserFetch ? [t(`apps.browserFetch.${browserFetch}`)] : []),
    ].join(' · ');
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
  };
}
