import { useI18n } from '@/frontend/contexts/I18nContext';

/** "12 tools · used by 3 agents", as far as FLUJO knows. */
export function useAppLine() {
  const { t, tp } = useI18n();
  return (toolCount: number | undefined, agents: number | undefined): string => [
    ...(toolCount === undefined ? [] : [tp('apps.toolCount', toolCount, { count: toolCount })]),
    ...(agents === undefined ? [] : [agents ? tp('apps.usedByAgents', agents, { count: agents }) : t('apps.unused')]),
  ].join(' · ');
}
