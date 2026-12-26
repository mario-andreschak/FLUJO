'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Box, Typography, useMediaQuery } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { useReading } from '@/frontend/hooks/useReading';
import Spinner from '@/frontend/components/shared/Spinner';
import { EmptyState, MainButton, QuietButton, TabbedContent } from '@/frontend/components/ui';
import { newestOffer } from '@/frontend/components/ui/undoPile';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useEditLease } from '@/frontend/hooks/useEditLease';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import type { PartToTry } from '@/frontend/utils/chatAddresses';
import { lazyEssential } from '@/frontend/lazy';
import { fieldOf } from '@/frontend/utils/keyboard';
import { trashService } from '@/frontend/services/trash';
import type { AgentRow } from '@/shared/types/agents';
import { DeletedMessage } from '@/frontend/components/trash/TrashActions';
import { AgentEditorContext, type AgentEditor } from '../steps/editor';
import { ownerOf } from '../steps/stepEdits';
import { AGENT_TABS, type AgentsNavigation, type AgentTab } from '../useAgentsAddress';
import type { useAis, useApps } from '../useAgentsData';
import type { AgentDocument } from './agentDocument';
import type { Built } from '../create/useBuildAgent';
import AgentHead from './AgentHead';
import BuiltNote from './BuiltNote';
import BuildTab, { ViewChoice } from './BuildTab';
import ChangeWithAi from './ChangeWithAi';
import CheckAgent from './CheckAgent';
import PutAsideNote from './PutAsideNote';
import ShareTab from './ShareTab';
import TryPanel from './TryPanel';
import { useTry } from './useTry';
import { useAgentState, useOpenedAgent } from './useAgentDocument';
import { useAskFlujoAgent } from './useAskFlujoAgent';
import VersionsTab from './VersionsTab';

const ImproveTab = lazyEssential(() => import('./ImproveTab'), { name: 'ImproveTab', loading: () => <Spinner /> });

export interface AgentPageProps {
  id: string;
  /** It was made here a moment ago, so the person goes on with it. */
  isNew: boolean;
  navigation: AgentsNavigation;
  agents: AgentRow[] | undefined;
  /** The agent with memory this one is a part of. The way back leads there. */
  owner?: { name: string; href: string };
  ais: ReturnType<typeof useAis>;
  apps: ReturnType<typeof useApps>;
  onConnectAi: () => void;
  onDuplicate: (id: string) => void;
  /** With its name as it is now. */
  onDelete: (name: string) => void;
  offerUndo: (message: ReactNode, undo: () => void) => void;
  onFailed: (text: string, reason: string) => void;
  /** Set right after an AI built this agent. */
  built: Built | undefined;
  onBuiltSeen: () => void;
}

/** One agent on a page of its own: how it works, how it gets better, what it was before and who may have it. */
export default function AgentPage(props: AgentPageProps) {
  const { t } = useI18n();
  const [opened, openAgain] = useOpenedAgent(props.id);
  if (opened === 'loading') return <Spinner />;
  if (opened === 'failed') return <EmptyState wholePage title={t('agentEdit.failed')} action={<QuietButton onClick={openAgain}>{t('ui.tryAgain')}</QuietButton>} />;
  if (opened === 'missing') {
    return (
      <EmptyState
        wholePage
        title={t('agentEdit.missing')}
        action={(
          <>
            <BringBack id={props.id} onBack={openAgain} />
            <QuietButton onClick={() => props.navigation.close()}>{t('agentEdit.allAgents')}</QuietButton>
          </>
        )}
      />
    );
  }
  return <OpenedAgent {...props} work={opened} />;
}

const findInTrash = async (id: string) => (await trashService.list('flow')).find(({ itemId }) => itemId === id)?.id;

/** Takes a deleted agent out of the trash again. */
function BringBack({ id, onBack }: { id: string; onBack: () => void }) {
  const { t } = useI18n();
  const { value: trashId } = useReading(id, findInTrash);
  const { isBusy, failed, run } = useDoing();
  if (!trashId) return null;
  return (
    <>
      {failed !== undefined && <Typography role="alert" color="error">{t('agentEdit.bringBackFailed')}</Typography>}
      <MainButton loading={isBusy} onClick={() => void run(() => trashService.restore(trashId), onBack)}>{t('ui.bringBack')}</MainButton>
    </>
  );
}

/** On `document`, so before the key of the messages with Undo: it is theirs when they are about something newer. */
function useUndoKeys({ changedAt, undo, redo }: AgentDocument) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey || (key !== 'z' && key !== 'y')) return;
      if (fieldOf(event.target)) return;
      const isRedo = key === 'y' || event.shiftKey;
      const offered = newestOffer();
      if (!isRedo && offered && offered.at >= (changedAt() ?? 0)) return;
      event.preventDefault();
      if (isRedo) redo();
      else undo();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [changedAt, undo, redo]);
}

function OpenedAgent({ id, isNew, work, navigation, agents, owner, ais, apps, onConnectAi, onDuplicate, onDelete, offerUndo, onFailed, built, onBuiltSeen }: AgentPageProps & { work: AgentDocument }) {
  const { t, formatList } = useI18n();
  const { agent, refused, isGone } = useAgentState(work);
  const wordsOf = useRefusalWords();
  const { others } = useEditLease('flow', id, true);
  const [sheet, setSheet] = useState<'change' | 'check'>();
  const trying = useTry();
  const isWide = useMediaQuery('(min-width: 1200px)', { noSsr: true });
  const [justAdded, setJustAdded] = useState<string>();
  const open = (step: string | undefined) => {
    setJustAdded(agent.nodes.some(node => node.id === step) ? undefined : step);
    const { step: shown } = navigation;
    const isPartOfShown = step !== undefined && (ownerOf(agent, step)?.id === shown || agent.edges.some(({ id: way, source }) => way === step && source === shown));
    navigation.change({ step }, step !== undefined && (!shown || isPartOfShown));
  };
  const startTry = (part: PartToTry) => void work.flush().then(() => {
    trying.begin(part);
    if (!navigation.isTrying) navigation.change({ isTrying: true }, !isWide);
  });
  useUndoKeys(work);
  useAskFlujoAgent({ agent, step: navigation.step, change: work.replace, openStep: open });

  const editor: AgentEditor = {
    agent,
    change: work.change,
    changeWithUndo: (edit, name, says) => {
      const undo = work.replace(edit);
      if (undo) offerUndo(<DeletedMessage name={name} message={says} />, undo);
      return undo !== undefined;
    },
    tellFailure: onFailed,
    models: ais.models,
    apps: apps.apps,
    agents,
    open,
    justAdded,
    openAgent: other => navigation.open({ agent: other, isPage: true }, agent.name),
    connectAi: onConnectAi,
    save: work.flush,
    tryStep: (step, alone) => startTry({ step, alone }),
    atWork: trying.atWork,
  };
  const content: Record<AgentTab, () => ReactNode> = {
    build: () => <BuildTab view={navigation.view} shown={navigation.step} />,
    improve: () => <ImproveTab shown={navigation.step} />,
    versions: () => <VersionsTab />,
    share: () => <ShareTab />,
  };

  return (
    <AgentEditorContext value={editor}>
      <Box sx={{ display: 'flex', gap: 3, alignItems: 'flex-start' }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <AgentHead
            work={work}
            isNew={isNew}
            ownerName={owner?.name}
            back={owner ? { label: owner.name, href: owner.href } : { label: navigation.cameFrom() ?? t('agents.title'), onClick: () => navigation.close() }}
            onTry={() => startTry({})}
            onChangeWithAi={() => setSheet('change')}
            onCheck={() => setSheet('check')}
            onDuplicate={() => void work.flush().then(() => onDuplicate(id))}
            onDelete={() => void work.flush().then(() => onDelete(agent.name))}
          />
          <div aria-live="polite">
            {others.length > 0 && <Typography variant="body2" color="textSecondary" sx={{ mt: 1 }}>{t('agentEdit.alsoChanging', { names: formatList(others.map(({ name }) => name)) })}</Typography>}
            {built && <BuiltNote built={built} onCheck={() => setSheet('check')} onClose={onBuiltSeen} />}
            <PutAsideNote work={work} apps={apps.apps} />
            {refused && <Alert severity="error" sx={{ mt: 1.5 }}>{t('agentEdit.refused', { reason: wordsOf(refused) })}</Alert>}
            {isGone && <Alert severity="warning" sx={{ mt: 1.5 }} action={<BringBack id={id} onBack={() => void work.flush()} />}>{t('agentEdit.gone')}</Alert>}
          </div>
          <Box sx={{ mt: 2 }}>
            <TabbedContent
              label={t('agentEdit.tabs')}
              tabs={AGENT_TABS.map(key => ({ key, label: t(`agentEdit.tab.${key}`) }))}
              selected={navigation.tab}
              onSelect={tab => navigation.change({ tab })}
              action={navigation.tab === 'build' && <ViewChoice view={navigation.view} onView={view => navigation.change({ view })} />}
            >
              <Box sx={{ pt: 2.5 }}>{content[navigation.tab]()}</Box>
            </TabbedContent>
          </Box>
        </Box>
        {navigation.isTrying && <TryPanel agent={agent} trying={trying} isBeside={isWide} onClose={() => navigation.change({ isTrying: false })} />}
      </Box>
      <ChangeWithAi isOpen={sheet === 'change'} onClose={() => setSheet(undefined)} />
      {sheet === 'check' && <CheckAgent onClose={() => setSheet(undefined)} />}
    </AgentEditorContext>
  );
}
