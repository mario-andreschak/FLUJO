import { useAskFlujoPage } from '@/frontend/contexts/AskFlujoContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AgentRow } from '@/shared/types/agents';

/** What Ask FLUJO sees while somebody looks through the agents. */
export function useAskFlujoAgents({ agents, search, open }: { agents: readonly AgentRow[] | undefined; search: string; open: AgentRow | undefined }) {
  const { t } = useI18n();
  useAskFlujoPage({
    scopeId: open ? `flow:${open.id}` : 'flows:dashboard',
    pageType: open ? 'flow' : 'flows',
    route: '/flows',
    title: open?.name ?? t('agents.title'),
    ...(open ? { identifiers: { flowId: open.id } } : {}),
    data: open ? { flow: open } : { flows: agents ?? [], searchTerm: search },
    capabilities: { notes: ['Each entry is a summary. Read an agent with the FLUJO tools for its steps.'] },
  });
}
