'use client';

import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { Alert } from '@mui/material';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import { agentHref } from '@/frontend/components/AgentWithMemory/agentPlace';
import AddModelSheet from '@/frontend/components/models/page/AddModelSheet';
import PackageWizard from '@/frontend/components/Packages/PackageWizard';
import { DeletedMessage, RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { QuietButton, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useOnScreen } from '@/frontend/hooks/useFreshRead';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import { trashService } from '@/frontend/services/trash';
import type { FlowLabelsChange } from '@/shared/types/flow/flowLabels';
import NewAgentSheet from './create/NewAgentSheet';
import type { AgentItem } from './list/agentItems';
import ChangeAiSheet, { type ChangedAgent } from './list/ChangeAiSheet';
import ListPage from './list/ListPage';
import AgentPage from './page/AgentPage';
import { useAgentsAddress } from './useAgentsAddress';
import { useAgents, useAgentsWithMemory, useAis, useApps } from './useAgentsData';

interface Undo {
  id: string;
  message: ReactNode;
  run: () => Promise<unknown>;
}

const deleteOne = async ({ id, kind }: AgentItem) => {
  if (kind === 'memory') return { trashId: (await personasService.delete(id)).id };
  const answer = await flowService.deleteFlow(id);
  if (!answer.success) throw new Error(answer.error);
  return answer.deleted;
};

/** All agents, the page of one, and the ways to a new one. What is open stands in the address. */
export default function AgentsPage() {
  const { t, tp } = useI18n();
  const router = useRouter();
  const navigation = useAgentsAddress();
  const list = useAgents();
  const memory = useAgentsWithMemory();
  const ais = useAis();
  const apps = useApps();
  const found = useLoaded(useSetupServices().subscriptions, 'found');
  const { messageOf } = useDeletedNotices();
  const isShown = useOnScreen();
  const [isConnecting, setConnecting] = useState(false);
  const [changing, setChanging] = useState<string[]>();
  const [sharing, setSharing] = useState<string[]>();
  const [showsDeletedPackages, setShowsDeletedPackages] = useState(false);
  const [undos, setUndos] = useState<Undo[]>([]);
  const [failed, setFailed] = useState<string>();
  const [ready, setReady] = useState<{ id: string; name: string }>();

  const readAgain = async () => { await Promise.all([list.readAgain(), memory.readAgain()]); };
  const deletion = useDeletion({ deleteOne, nameOf: ({ name }: AgentItem) => name || t('agents.noName'), severalText: count => tp('agents.deletedSeveral', count), reload: readAgain });
  const offerUndo = (message: ReactNode, run: Undo['run']) => setUndos(shown => [...shown, { id: uuidv4(), message, run }]);
  const dismiss = (id: string) => { setUndos(shown => shown.filter(undo => undo.id !== id)); deletion.dismiss(id); };
  const attempt = async (action: () => Promise<unknown>, sentence: string) => {
    setFailed(undefined);
    try {
      await action();
    } catch {
      setFailed(sentence);
    }
    await readAgain();
  };

  const removeUnfinished = async (items: readonly AgentItem[]) => {
    const drafts = memory.found?.unfinished.filter(({ id }) => items.some(item => item.id === id)) ?? [];
    if (!drafts.length) return;
    await attempt(async () => { for (const { id, revision } of drafts) await personasService.deleteDraft(id, { expectedRevision: revision }); }, t('trash.deleteFailed'));
    const text = drafts.length === 1 ? <DeletedMessage name={drafts[0].payload.name || t('agents.noName')} message={t('trash.deleted')} /> : tp('agents.deletedSeveral', drafts.length);
    offerUndo(text, async () => { for (const { id, payload } of drafts) await personasService.createDraft({ id, payload }); });
  };
  const remove = (items: readonly AgentItem[]) => {
    if (navigation.agent && items.some(({ id }) => id === navigation.agent)) navigation.close();
    void removeUnfinished(items.filter(({ kind }) => kind === 'unfinished'));
    const others = items.filter(({ kind }) => kind !== 'unfinished');
    if (others.length) void deletion.remove(others);
  };
  const removeAgent = (id: string) => {
    const row = list.agents?.find(agent => agent.id === id);
    remove([{ id, kind: 'agent', name: row?.name ?? '', about: '', folder: '', isStarred: false, ais: [], needsAi: false }]);
  };
  const duplicate = (id: string) => attempt(async () => {
    const original = await flowService.readFlow(id);
    if (!original) throw new Error('This agent is gone.');
    const { personaOwnership: _owner, apiName: _name, createdAt: _created, updatedAt: _updated, ...agent } = original;
    const copy = { ...agent, id: uuidv4(), name: t('agents.copyName', { name: agent.name }) };
    const saved = await flowService.addFlow(copy);
    if (!saved.success) throw new Error(saved.error);
    if (isShown.current) navigation.open({ agent: copy.id, isPage: true });
  }, t('agents.notCopied'));
  const label = (ids: string[], change: FlowLabelsChange) => attempt(async () => {
    const answers = await Promise.all(ids.map(id => flowService.setFlowLabels(id, change)));
    if (answers.some(({ success }) => !success)) throw new Error('Not every agent was changed.');
  }, t('agents.notChanged'));
  const aiChanged = (changed: ChangedAgent[]) => {
    setChanging(undefined);
    void readAgain();
    if (changed.length) offerUndo(tp('agents.changeAi.done', changed.length), async () => { for (const { before, after } of changed) await flowService.saveChanges(after, { ...after, nodes: before.nodes }); });
  };

  const ownerId = list.agents?.find(({ id }) => id === navigation.agent)?.personaId;
  const owner = memory.found?.agents.find(({ id }) => id === ownerId);
  const rows = list.agents?.filter(({ id }) => changing?.includes(id)) ?? [];

  return (
    <>
      {(failed || deletion.failed) && <Alert severity="error" onClose={() => { setFailed(undefined); deletion.forgetFailure(); }} sx={{ mb: 2 }}>{failed ?? deletion.failed}</Alert>}
      {ready && (
        <Alert severity="success" onClose={() => setReady(undefined)} sx={{ mb: 2 }}>
          {t('agents.new.ready', { name: ready.name })}{' '}
          <QuietButton size="small" onClick={() => { setReady(undefined); navigation.open({ agent: ready.id, isPage: true }); }}>{t('agents.new.show')}</QuietButton>
        </Alert>
      )}
      {navigation.agent && navigation.isPage ? (
        <AgentPage
          key={navigation.agent}
          id={navigation.agent}
          navigation={navigation}
          agents={list.agents}
          owner={owner && { name: owner.name, href: agentHref(owner.id, { tab: 'setup' }) }}
          ais={ais}
          apps={apps}
          onConnectAi={() => setConnecting(true)}
          onDuplicate={id => void duplicate(id)}
          onDelete={removeAgent}
        />
      ) : (
        <ListPage
          navigation={navigation}
          list={list}
          memory={memory}
          models={ais.models}
          actions={{
            chat: id => router.push(`/chat?flow=${encodeURIComponent(id)}`),
            duplicate: id => void duplicate(id),
            changeAi: setChanging,
            share: setSharing,
            label: (ids, change) => void label(ids, change),
            remove,
          }}
        />
      )}
      <NewAgentSheet
        navigation={navigation}
        models={ais.models}
        apps={apps.apps ?? []}
        unfinished={memory.found?.unfinished}
        isAway={isConnecting || showsDeletedPackages}
        onConnectAi={() => setConnecting(true)}
        onChanged={() => { void readAgain(); void ais.readAgain(); void apps.readAgain(); }}
        onReady={(id, name) => setReady({ id, name })}
        onPackageRemoved={(name, deleted) => {
          offerUndo(<DeletedMessage name={name} message={messageOf(deleted)} />, () => trashService.restore(deleted.trashId));
          void readAgain();
        }}
        onTemplateDeleted={({ name }, bringBack) => offerUndo(<DeletedMessage name={name} message={t('trash.deleted')} />, bringBack)}
        onDeletedPackages={() => setShowsDeletedPackages(true)}
      />
      <AddModelSheet
        at={isConnecting ? 'menu' : undefined}
        found={found}
        models={ais.models ?? []}
        onClose={() => setConnecting(false)}
        onAdded={() => void ais.readAgain().then(() => { found.readAgain(); setConnecting(false); })}
      />
      {changing && rows.length > 0 && <ChangeAiSheet agents={rows} models={ais.models ?? []} onClose={() => setChanging(undefined)} onChanged={aiChanged} />}
      {sharing && <PackageWizard open flowIds={sharing} onClose={() => setSharing(undefined)} />}
      <RecentlyDeletedDialog kind="package" open={showsDeletedPackages} onClose={() => setShowsDeletedPackages(false)} onRestored={readAgain} />
      <UndoToast
        items={[...deletion.toasts, ...undos.map(({ id, message, run }) => ({ id, message, onUndo: () => { dismiss(id); void attempt(run, t('trash.restoreFailed')); } }))]}
        onDismiss={dismiss}
      />
    </>
  );
}
