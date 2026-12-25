'use client';

import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { Alert } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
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
import { useAgents, useAgentsWithMemory, useAis, useApps, type FoundWithMemory } from './useAgentsData';

interface Undo {
  id: string;
  message: ReactNode;
  run: () => Promise<unknown>;
}

const messageFrom = (error: unknown) => error instanceof Error ? error.message : String(error);
const deleteOne = async (id: string, withMemory?: FoundWithMemory) => {
  const isAgent = withMemory?.agents.some(agent => agent.id === id);
  if (!isAgent && !withMemory?.unfinished.some(draft => draft.id === id)) {
    const { deleted, error } = await flowService.deleteFlow(id);
    return { deleted, error };
  }
  try {
    const entry = await (isAgent ? personasService.delete(id) : personasService.deleteDraft(id));
    return { deleted: entry && { trashId: entry.id } };
  } catch (error) {
    return { error: messageFrom(error) };
  }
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
  const [trash, setTrash] = useState<{ kind: string; onRestored: () => void }>();
  const [undos, setUndos] = useState<Undo[]>([]);
  const [failed, setFailed] = useState<{ text: string; reason: string }>();
  const [ready, setReady] = useState<{ id: string; name: string }>();

  const readAgain = async () => { await Promise.all([list.readAgain(), memory.readAgain()]); };
  const deletion = useDeletion({
    idOf: ({ id }: AgentItem) => id,
    nameOf: ({ name }: AgentItem) => name || t('agents.noName'),
    deleteOne: id => deleteOne(id, memory.found),
    severalText: ({ length }) => tp('agents.deletedSeveral', length),
    failedText: t('trash.deleteFailed'),
    reload: readAgain,
  });
  const offerUndo = (message: ReactNode, run: Undo['run']) => setUndos(shown => [...shown, { id: uuidv4(), message, run }]);
  const dismiss = (id: string) => { setUndos(shown => shown.filter(undo => undo.id !== id)); deletion.dismiss(id); };
  const attempt = async (action: () => Promise<unknown>, sentence: string) => {
    setFailed(undefined);
    try {
      await action();
    } catch (error) {
      setFailed({ text: sentence, reason: messageFrom(error) });
    }
    await readAgain();
  };

  const remove = (items: readonly AgentItem[]) => {
    if (navigation.agent && items.some(({ id }) => id === navigation.agent)) navigation.close();
    void deletion.remove(items);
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

  const connected = () => void ais.readAgain().then(() => { found.readAgain(); setConnecting(false); });

  const ownerId = list.agents?.find(({ id }) => id === navigation.agent)?.personaId;
  const owner = memory.found?.agents.find(({ id }) => id === ownerId);
  const rows = list.agents?.filter(({ id }) => changing?.includes(id)) ?? [];

  const failure = failed ?? deletion.failed;

  return (
    <>
      <Failed reason={failure?.reason} onClose={() => { setFailed(undefined); deletion.forgetFailure(); }}>{failure?.text}</Failed>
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
          leaving={deletion.leaving}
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
        isAway={isConnecting || trash !== undefined}
        onConnectAi={() => setConnecting(true)}
        onChanged={() => { void readAgain(); void ais.readAgain(); void apps.readAgain(); }}
        onReady={(id, name) => setReady({ id, name })}
        onPackageRemoved={(name, deleted, readPackages) => {
          offerUndo(<DeletedMessage name={name} message={messageOf(deleted)} />, () => trashService.restore(deleted.trashId).then(readPackages));
          void readAgain();
        }}
        onTemplateDeleted={({ label, id }, readTemplates) => offerUndo(<DeletedMessage name={label} message={t('trash.deleted')} />, () => trashService.restore(id).then(readTemplates))}
        onRecentlyDeleted={setTrash}
      />
      <AddModelSheet
        at={isConnecting ? 'menu' : undefined}
        found={found}
        models={ais.models ?? []}
        onClose={() => setConnecting(false)}
        onAdded={connected}
        onSignedIn={connected}
      />
      {changing && rows.length > 0 && <ChangeAiSheet agents={rows} models={ais.models ?? []} onClose={() => setChanging(undefined)} onChanged={aiChanged} />}
      {sharing && <PackageWizard flowIds={sharing} onClose={() => setSharing(undefined)} />}
      {trash && <RecentlyDeletedDialog open kind={trash.kind} onClose={() => setTrash(undefined)} onRestored={async () => { trash.onRestored(); await readAgain(); }} />}
      <UndoToast
        items={[...deletion.toasts, ...undos.map(({ id, message, run }) => ({ id, message, onUndo: () => { dismiss(id); void attempt(run, t('trash.restoreFailed')); } }))]}
        onDismiss={dismiss}
      />
    </>
  );
}
