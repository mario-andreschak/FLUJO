'use client';

import { useMemo, useState } from 'react';
import { Alert, Box, useMediaQuery } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { EmptyState, MainButton, QuietButton, TabbedContent } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useEditLease } from '@/frontend/hooks/useEditLease';
import { useKeyPress } from '@/frontend/hooks/useKeyPress';
import { trashService } from '@/frontend/services/trash';
import type { AgentRow } from '@/shared/types/agents';
import { AgentEditorContext, type AgentEditor } from '../steps/editor';
import { AGENT_TABS, type AgentsNavigation, type AgentTab } from '../useAgentsAddress';
import type { useAis, useApps } from '../useAgentsData';
import type { AgentDocument } from './agentDocument';
import AgentHead from './AgentHead';
import BuildTab from './BuildTab';
import ChangeWithAi from './ChangeWithAi';
import CheckAgent from './CheckAgent';
import ImproveTab from './ImproveTab';
import ShareTab from './ShareTab';
import TryPanel from './TryPanel';
import { useAgentState, useOpenedAgent } from './useAgentDocument';
import VersionsTab from './VersionsTab';

export interface AgentPageProps {
  id: string;
  navigation: AgentsNavigation;
  agents: AgentRow[] | undefined;
  ais: ReturnType<typeof useAis>;
  apps: ReturnType<typeof useApps>;
  onConnectAi: () => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
}

/** One agent on a page of its own: how it works, how it gets better, what it was before and who may have it. */
export default function AgentPage(props: AgentPageProps) {
  const { t } = useI18n();
  const opened = useOpenedAgent(props.id);
  if (opened === 'loading') return <Spinner />;
  if (opened === 'failed') return <EmptyState title={t('agentEdit.failed')} />;
  if (opened === 'missing') return <Missing {...props} />;
  return <OpenedAgent {...props} document={opened} />;
}

function Missing({ id, navigation }: AgentPageProps) {
  const { t } = useI18n();
  return (
    <EmptyState
      title={t('agentEdit.missing')}
      action={<Stack2><BringBack id={id} onBack={() => window.location.reload()} /><MainButton onClick={() => navigation.close()}>{t('agentEdit.allAgents')}</MainButton></Stack2>}
    />
  );
}

const Stack2 = ({ children }: { children: React.ReactNode }) => <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, justifyContent: 'center' }}>{children}</Box>;

/** Takes a deleted agent out of the trash again. */
function BringBack({ id, onBack }: { id: string; onBack: () => void }) {
  const { t } = useI18n();
  const [hasFailed, setFailed] = useState(false);
  const restore = async () => {
    try {
      const entry = (await trashService.list('flow')).find(item => item.itemId === id);
      if (!entry) throw new Error('not in the trash');
      await trashService.restore(entry.id);
      onBack();
    } catch {
      setFailed(true);
    }
  };
  return hasFailed ? <Alert severity="error">{t('agentEdit.bringBackFailed')}</Alert> : <QuietButton onClick={() => void restore()}>{t('agentEdit.bringBack')}</QuietButton>;
}

function OpenedAgent({ id, document, navigation, agents, ais, apps, onConnectAi, onDuplicate, onDelete }: AgentPageProps & { document: AgentDocument }) {
  const { t, formatList } = useI18n();
  const state = useAgentState(document);
  const { agent } = state;
  const { others } = useEditLease('flow', id, true);
  const [sheet, setSheet] = useState<'change' | 'check'>();
  const isWide = useMediaQuery('(min-width: 1200px)', { noSsr: true });

  useKeyPress(event => {
    const key = event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || (key !== 'z' && key !== 'y')) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, [contenteditable="true"]')) return;
    event.preventDefault();
    if (key === 'y' || event.shiftKey) document.redo();
    else document.undo();
  });

  const editor = useMemo<AgentEditor>(() => ({
    agent,
    change: document.change,
    models: ais.models,
    apps: apps.apps,
    agents,
    open: step => navigation.change({ step }),
    openAgent: other => navigation.open({ agent: other, isPage: true }),
    connectAi: onConnectAi,
    save: document.flush,
  }), [agent, document, ais.models, apps.apps, agents, navigation, onConnectAi]);

  const tryIt = async () => {
    await document.flush();
    navigation.change({ isTrying: true });
  };
  const content: Record<AgentTab, () => React.ReactNode> = {
    build: () => <BuildTab view={navigation.view} shown={navigation.step} onView={view => navigation.change({ view })} />,
    improve: () => <ImproveTab />,
    versions: () => <VersionsTab document={document} />,
    share: () => <ShareTab />,
  };
  const trying = <TryPanel key={id} agent={agent} isBeside={isWide} onClose={() => navigation.change({ isTrying: false })} />;

  return (
    <AgentEditorContext value={editor}>
      <Box sx={{ display: 'flex', gap: 3, alignItems: 'flex-start' }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <AgentHead
            document={document}
            isTrying={navigation.isTrying}
            onAll={() => navigation.close()}
            onTry={() => void tryIt()}
            onChangeWithAi={() => setSheet('change')}
            onCheck={() => setSheet('check')}
            onDuplicate={() => onDuplicate(id)}
            onDelete={() => onDelete(id)}
          />
          <div aria-live="polite">
            {others.length > 0 && <Alert severity="info" sx={{ mt: 1.5 }}>{t('agentEdit.alsoChanging', { names: formatList(others.map(({ name }) => name)) })}</Alert>}
            {state.refused && <Alert severity="error" sx={{ mt: 1.5 }}>{t('agentEdit.refused', { reason: state.refused })}</Alert>}
            {state.isGone && <Alert severity="warning" sx={{ mt: 1.5 }} action={<BringBack id={id} onBack={() => void document.flush()} />}>{t('agentEdit.gone')}</Alert>}
          </div>
          <Box sx={{ mt: 2 }}>
            <TabbedContent label={t('agentEdit.tabs')} tabs={AGENT_TABS.map(key => ({ key, label: t(`agentEdit.tab.${key}`) }))} selected={navigation.tab} onSelect={tab => navigation.change({ tab })}>
              <Box sx={{ pt: 2.5 }}>{content[navigation.tab]()}</Box>
            </TabbedContent>
          </Box>
        </Box>
        {navigation.isTrying && trying}
      </Box>
      {sheet === 'change' && <ChangeWithAi onClose={() => setSheet(undefined)} />}
      {sheet === 'check' && <CheckAgent onClose={() => setSheet(undefined)} />}
    </AgentEditorContext>
  );
}
