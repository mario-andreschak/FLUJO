'use client';

import { Activity, useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import isEqual from 'lodash/isEqual';
import uniqWith from 'lodash/uniqWith';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { Alert } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { useFileDrop } from '@/frontend/hooks/useFileDrop';
import { useReading } from '@/frontend/hooks/useReading';
import { agentHref } from '@/frontend/components/AgentWithMemory/agentPlace';
import AddModelSheet from '@/frontend/components/models/page/AddModelSheet';
import { PackageWizard } from '@/frontend/components/Packages/lazily';
import { packageInFile, type PackageToInstall } from '@/frontend/components/Packages/packageToInstall';
import { DeletedMessage, RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { QuietButton, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import { trashService } from '@/frontend/services/trash';
import type { FlowLabelsChange } from '@/shared/types/flow/flowLabels';
import NewAgentSheet from './create/NewAgentSheet';
import type { Built } from './create/useBuildAgent';
import type { AgentItem } from './list/agentItems';
import ChangeAiSheet, { type ChangedAgent } from './list/ChangeAiSheet';
import ListPage from './list/ListPage';
import AgentPage from './page/AgentPage';
import { useAgentsAddress } from './useAgentsAddress';
import { useAgents, useAgentsWithMemory, useAis, useApps, type FoundWithMemory } from './useAgentsData';

interface Undo {
  id: string;
  message: ReactNode;
  run: () => unknown;
}

type Named = Pick<AgentItem, 'id' | 'name'>;

const messageFrom = (error: unknown) => error instanceof Error ? error.message : String(error);
const deleteOne = async (id: string, withMemory?: FoundWithMemory) => {
  const isAgent = withMemory?.agents.some(agent => agent.id === id);
  if (!isAgent && !withMemory?.unfinished.some(draft => draft.id === id)) {
    const { deleted, error } = await flowService.deleteFlow(id);
    return { deleted, error };
  }
  try {
    const entry = await (isAgent ? personasService.delete(id) : personasService.deleteDraft(id));
    return { deleted: entry && { trashId: entry.id, restingAutomations: entry.counts?.automations, stoppedChats: entry.counts?.stoppedChats } };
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
  const found = useReading('found', useSetupServices().subscriptions);
  const { messageOf } = useDeletedNotices();
  const [isConnecting, setConnecting] = useState(false);
  const [changing, setChanging] = useState<string[]>();
  const [toInstall, setToInstall] = useState<PackageToInstall[]>([]);
  const isFileOver = useFileDrop(files => { if (!opened) void Promise.all(files.map(packageInFile)).then(dropped => setToInstall(waiting => uniqWith([...waiting, ...dropped], isEqual))); }) && !navigation.isPage;
  const [sharing, setSharing] = useState<string[]>();
  const [trash, setTrash] = useState<{ kind: string; onRestored: () => void }>();
  const [undos, setUndos] = useState<Undo[]>([]);
  const [failed, setFailed] = useState<{ text: string; reason: string }>();
  const [ready, setReady] = useState<{ id: string; name: string }>();
  const [built, setBuilt] = useState<Built>();
  const [deletedHere, setDeletedHere] = useState<ReadonlySet<string>>(new Set());
  const [hasShownList, setHasShownList] = useState(false);
  const [made, setMade] = useState<string>();

  const readAgain = async () => { await Promise.all([list.readAgain(), memory.readAgain()]); };
  const deletion = useDeletion({
    idOf: ({ id }: Named) => id,
    nameOf: ({ name }: Named) => name || t('agents.noName'),
    deleteOne: id => deleteOne(id, memory.found),
    severalText: ({ length }) => tp('agents.deletedSeveral', length),
    failedText: t('trash.deleteFailed'),
    reload: readAgain,
  });
  const offerUndo = (message: ReactNode, run: Undo['run']) => setUndos(shown => [...shown, { id: uuidv4(), message, run }]);
  const dismiss = (id: string) => { setUndos(shown => shown.filter(undo => undo.id !== id)); deletion.dismiss(id); };
  const attempt = async (action: () => unknown, sentence: string) => {
    setFailed(undefined);
    try {
      await action();
    } catch (error) {
      setFailed({ text: sentence, reason: messageFrom(error) });
    }
    await readAgain();
  };

  const remove = (items: readonly Named[]) => {
    setDeletedHere(before => new Set([...before, ...items.map(({ id }) => id)]));
    void deletion.remove(items);
  };
  const duplicate = (id: string) => attempt(async () => {
    const original = await flowService.readFlow(id);
    if (!original) throw new Error(t('gone.noName.agent'));
    const { personaOwnership: _owner, apiName: _name, createdAt: _created, updatedAt: _updated, ...agent } = original;
    const copy = { ...agent, id: uuidv4(), name: t('agents.copyName', { name: agent.name }) };
    const saved = await flowService.addFlow(copy);
    if (!saved.success) throw new Error(saved.error);
    navigation.open({ agent: copy.id, isPage: true });
  }, t('agents.notCopied'));
  const label = (ids: string[], change: FlowLabelsChange) => attempt(async () => {
    const answers = await Promise.all(ids.map(id => flowService.setFlowLabels(id, change)));
    if (ids.length > 1) {
      const before = list.agents?.filter(({ id }) => ids.includes(id)) ?? [];
      offerUndo(tp('agents.changedSeveral', ids.length), () => Promise.all(before.map(({ id, favorite = false, folder = null }) =>
        flowService.setFlowLabels(id, change.folder === undefined ? { favorite } : { folder }))));
    }
    const refused = answers.find(answer => !answer.success);
    if (refused) throw new Error(refused.error);
  }, t('agents.notChanged'));
  const aiChanged = (changed: ChangedAgent[]) => {
    void readAgain();
    if (changed.length) offerUndo(tp('agents.changeAi.done', changed.length), async () => { for (const { before, after } of changed) await flowService.saveChanges(after, { ...after, nodes: before.nodes }); });
  };

  const connected = () => void ais.readAgain().then(() => { void found.readAgain(); setConnecting(false); });

  const ownerId = list.agents?.find(({ id }) => id === navigation.agent)?.personaId;
  const owner = memory.found?.agents.find(({ id }) => id === ownerId);
  const rows = list.agents?.filter(({ id }) => changing?.includes(id)) ?? [];

  const failure = failed ?? deletion.failed;

  const isThere = (id: string) => [list.agents, memory.found?.agents, memory.found?.unfinished].some(items => items?.some(item => item.id === id));
  const wasDeleted = navigation.agent !== undefined && deletedHere.has(navigation.agent) && (deletion.leaving.has(navigation.agent) || !isThere(navigation.agent));
  const leaveDeleted = useEffectEvent(() => navigation.close());
  useEffect(() => { if (wasDeleted) leaveDeleted(); }, [wasDeleted, navigation.agent, navigation.isPage]);
  const opened = navigation.isPage && !wasDeleted ? navigation.agent : undefined;
  if (!opened && !hasShownList) setHasShownList(true);
  useEffect(() => opened && opened === made ? () => setMade(undefined) : undefined, [opened, made]);

  return (
    <>
      <Failed reason={failure?.reason} onClose={() => { setFailed(undefined); deletion.forgetFailure(); }}>{failure?.text}</Failed>
      {isFileOver && <Alert severity="info" sx={{ position: 'sticky', top: 'var(--page-top)', zIndex: 2, mb: 2 }}>{t('agents.new.file.drop')}</Alert>}
      {ready && (
        <Alert severity="success" onClose={() => setReady(undefined)} sx={{ mb: 2 }}>
          {t('agents.new.ready', { name: ready.name })}{' '}
          <QuietButton size="small" onClick={() => { setReady(undefined); navigation.open({ agent: ready.id, isPage: true }); }}>{t('agents.new.show')}</QuietButton>
        </Alert>
      )}
      {sharing && <PackageWizard flowIds={sharing} onClose={() => setSharing(undefined)} />}
      {opened && (
        <AgentPage
          key={opened}
          id={opened}
          isNew={opened === made}
          navigation={navigation}
          agents={list.agents}
          owner={owner && { name: owner.name, href: agentHref(owner.id, { tab: 'setup' }) }}
          ais={ais}
          apps={apps}
          onConnectAi={() => setConnecting(true)}
          onDuplicate={id => void duplicate(id)}
          onDelete={name => remove([{ id: opened, name }])}
          offerUndo={offerUndo}
          built={built?.agent.id === opened ? built : undefined}
          onBuiltSeen={() => setBuilt(undefined)}
          onFailed={(text, reason) => setFailed({ text, reason })}
        />
      )}
      {hasShownList && (
        <Activity mode={opened ? 'hidden' : 'visible'}>
          <ListPage
            navigation={wasDeleted ? { ...navigation, agent: undefined } : navigation}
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
        </Activity>
      )}
      <NewAgentSheet
        navigation={navigation}
        models={ais.models}
        apps={apps.apps ?? []}
        unfinished={memory.found?.unfinished}
        isAway={isConnecting || trash !== undefined}
        toInstall={toInstall[0]}
        onInstall={chosen => setToInstall(waiting => chosen ? [chosen] : waiting.slice(1))}
        onConnectAi={() => setConnecting(true)}
        onChanged={() => { void readAgain(); void ais.readAgain(); void apps.readAgain(); }}
        onBuilt={(made, isClosed) => {
          setBuilt(made);
          if (isClosed) setReady(made.agent);
        }}
        onMade={setMade}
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
      {trash && <RecentlyDeletedDialog open kind={trash.kind} onClose={() => setTrash(undefined)} onRestored={async () => { trash.onRestored(); await readAgain(); }} />}
      <UndoToast
        items={[...deletion.toasts, ...undos.map(({ id, message, run }) => ({ id, message, onUndo: () => { dismiss(id); void attempt(run, t('trash.restoreFailed')); } }))]}
        onDismiss={dismiss}
      />
    </>
  );
}
