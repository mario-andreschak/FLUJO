'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import WaitingValues from '@/frontend/components/shared/values/WaitingValues';
import { v4 as uuid } from 'uuid';
import { newChatWithAi } from '@/frontend/utils/chatAddresses';
import { Failed } from '@/frontend/chat/setup/Failed';
import { reasonOf } from '@/frontend/utils/request';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useReading } from '@/frontend/hooks/useReading';
import { useAfterMachineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import { useModelTest } from '@/frontend/components/models/list/useModelTest';
import CopyToTeamButton from '@/frontend/components/shared/CopyToTeamButton';
import GroupedList from '@/frontend/components/shared/list/GroupedList';
import ItemMenu from '@/frontend/components/shared/list/ItemMenu';
import type { Move } from '@/frontend/components/shared/list/moves';
import { useChoosing } from '@/frontend/components/shared/list/useChoosing';
import { useListLook, useListView } from '@/frontend/components/shared/list/useListView';
import Spinner from '@/frontend/components/shared/Spinner';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { EmptyState, ListAndDetails, MainButton, PageLayout, QuietButton, Said, UndoToast, type MoreMenuItem, type UndoToastItem } from '@/frontend/components/ui';
import { GoneHere } from '@/frontend/components/trash/Gone';
import NotRead from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import { modelService } from '@/frontend/services/model';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { rowAfter } from '@/frontend/utils/rowAfter';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { answersNewChats, canAnswerChats } from '@/shared/types/model/newChats';
import type { KeyAnswer } from '@/shared/types/model/keyCheck';
import type { DetectedSubscription } from '@/shared/types/model/subscriptions';
import { collectFolders } from '@/utils/shared/cardGrouping';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { modelUsage } from '@/utils/shared/whereUsed';
import AddModelSheet, { isSignInOf } from './AddModelSheet';
import { changesOf, type ConnectionDraft } from './connectionDraft';
import MakeAgentDialog from './MakeAgentDialog';
import ModelDetails, { type Repairing } from './ModelDetails';
import { connectionLine } from './modelFacts';
import ModelSetup from './ModelSetup';
import { connectionOf } from '@/shared/types/model/connection';
import ModelRow from './ModelRow';
import { modelLens } from './modelLens';
import { changesBack, changesOfMove, folderOf, nameOfModel } from './modelOrder';
import { isBroken, useModelStates, type ModelState, type TestOutcome } from './modelState';
import { useAskFlujoModels } from './useAskFlujoModels';
import { useModelAddress } from './useModelAddress';
import { useModelDeletion } from './useModelDeletion';
import { useModels } from './useModels';
import { hasTypedKey, useConnectionDrafts } from './useConnectionDrafts';
import { useNewChatAi } from './useNewChatAi';

const NO_SIGN_INS: DetectedSubscription[] = [];
const NO_AGENTS: Flow[] = [];
const SETUP_OF_PLAN = { claude: 'claude-subscription', chatgpt: 'codex-subscription', google: 'antigravity-cli' } as const;

const loadWithMemory = () => personasService.list();
const loadAutomations = async () => (await plannedExecutionsService.list()).executions.map(({ execution }) => execution);
const loadFlows = () => flowService.loadFlows({ refresh: true });

/** The AIs chats and agents use: the list on the left, the open one on the right. */
export default function AiModelsPage() {
  const i18n = useI18n();
  const { t, formatNumber } = i18n;
  const { settings } = useStorage();
  const address = useModelAddress();
  const { models: known, isLoaded, failure, problems, gone, load, save, change, saveTogether, forgetGone } = useModels();
  useAfterMachineChangeUndone('model', load);
  const { subscriptions, forgetLastAnswerer } = useSetupServices();
  const found = useReading('found', subscriptions);
  const flows = useReading('flows', loadFlows);
  const withMemory = useReading('withMemory', loadWithMemory);
  const automations = useReading('automations', loadAutomations);
  const [tested, setTested] = useState<Record<string, TestOutcome>>({});
  const [focusId, setFocusId] = useState<string>();
  const onFocused = useCallback(() => setFocusId(undefined), []);
  const { drafts, setDraft } = useConnectionDrafts();
  const deletion = useModelDeletion({
    save,
    reload: load,
    onDelete: items => items.forEach(({ id }) => setDraft(id, undefined)),
    onBack: ([first]) => setFocusId(first),
  });
  const { leaving } = deletion;
  const models = useMemo(() => known.filter(({ id }) => !leaving.has(id)), [known, leaving]);
  const latestModels = useLatest(models);
  const { ai: answerer, readAgain: readAnswererAgain } = useNewChatAi(models, flows.value ?? NO_AGENTS);
  const [undos, setUndos] = useState<UndoToastItem[]>([]);
  const [failed, setFailed] = useState<string>();
  const look = useListLook('models');
  const [isTechnicalOpen, setIsTechnicalOpen] = useUiPreference('flujo-ui:advanced:model-form', false);
  const [repairing, setRepairing] = useState<Repairing>();
  const savedStateOf = useModelStates(known, found.value ?? NO_SIGN_INS, tested);
  const stateOf = useCallback((model: Model): ModelState | undefined => {
    const state = savedStateOf(model);
    return drafts[model.id] && !isBroken(state) ? { kind: 'unsaved' } : state;
  }, [savedStateOf, drafts]);
  const [keyAnswers, setKeyAnswers] = useState<Record<string, KeyAnswer | 'asking'>>({});
  const checkKey = async (id: string) => {
    setKeyAnswers(answers => ({ ...answers, [id]: 'asking' }));
    const answer = await modelService.checkSavedKey(id);
    setKeyAnswers(answers => ({ ...answers, [id]: answer }));
  };
  const saveConnection = async (id: string, changes: ModelChanges) => {
    const { problem } = await saveTogether(id, changes);
    if (problem) return problem.message;
    setTested(({ [id]: _before, ...others }) => others);
    if (hasTypedKey(changes)) void checkKey(id);
    return undefined;
  };
  const [setupId, setSetupId] = useState<string>();
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [aiOfAgent, setAiOfAgent] = useState<Model>();
  const [addedId, setAddedId] = useState<string>();

  // FLUJO adds a found sign-in by itself while it has no AI at all, so look again once the search is over.
  const hasNone = isLoaded && models.length === 0;
  useEffect(() => {
    if (hasNone && found.value?.length) void load();
  }, [hasNone, found.value, load]);

  const allRunHere = models.length > 0 && models.every(model => connectionOf(model, models).kind === 'here');
  const names = useMemo(() => distinctModelNames(models), [models]);
  const lens = useMemo(() => modelLens(t, {
    nameOf: model => names.get(model.id) ?? nameOfModel(model),
    lineOf: model => connectionLine(connectionOf(model, models), { t }),
    sizeOf: ({ contextWindow }) => contextWindow ? t('aiModels.size', { count: formatNumber(contextWindow, { notation: 'compact' }) }) : t('aiModels.sizeUnknown'),
    stateOf,
  }), [t, names, models, formatNumber, stateOf]);
  const ranks = useMemo(() => new Map(models.map(({ id }, at) => [id, at])), [models]);
  const rankOf = useCallback((id: string) => ranks.get(id) ?? Infinity, [ranks]);
  const view = useListView({ look, items: models, lens, rankOf, firstId: models[0]?.id });
  const usage = useMemo(
    () => flows.value && modelUsage(flows.value, models, withMemory.value, automations.value),
    [flows.value, models, withMemory.value, automations.value],
  );
  const folders = useMemo(() => collectFolders([...models], folderOf), [models]);

  const wanted = models.find(({ id }) => id === address.openId);
  // What is open beside the list stays open while a new name or place moves its row. Once it is gone, the next one opens.
  const [last, setLast] = useState<{ id?: string; nextId?: string }>({});
  const rows = view.shown;
  const open = wanted ?? models.find(({ id }) => id === last.id) ?? models.find(({ id }) => id === last.nextId) ?? rows[0];
  const nextId = rowAfter(rows, row => row === open)?.id;
  if (open?.id !== last.id || nextId !== last.nextId) setLast({ id: open?.id, nextId });

  const changeForPerson = useCallback((model: Model, changes: ModelChanges) => {
    const place = models[models.findIndex(({ id }) => id === model.id) + 1]?.id ?? null;
    const before = Object.fromEntries(Object.keys(changes).map(field => [field, field === 'before' ? place : model[field as keyof Model] ?? null]));
    const id = uuid();
    change(model.id, changes);
    setUndos(items => [...items, {
      id,
      message: t('aiModels.askFlujoChanged', { name: nameOfModel(model) }),
      onUndo: () => {
        change(model.id, before);
        setUndos(rest => rest.filter(item => item.id !== id));
      },
    }]);
  }, [change, models, t]);
  useAskFlujoModels({ models, search: look.search, open: wanted, onChange: changeForPerson });

  const fromLink = useMemo((): Repairing | undefined => (
    address.leadsToKey && address.openId !== undefined ? { id: address.openId, what: 'key' } : undefined
  ), [address.leadsToKey, address.openId]);
  const wantsRepair = repairing ?? fromLink;

  const choosing = useChoosing({
    shown: rows.map(({ id }) => id),
    openId: open?.id,
    onOpen: id => { setFailed(undefined); setRepairing(undefined); address.openModel(id); },
  });

  const inSetup = models.find(({ id }) => id === setupId);
  const tries = inSetup ?? open;
  const test = useModelTest(tries ?? null, {
    isUnsaved: tries !== undefined && drafts[tries.id] !== undefined,
    onTested: (id, outcome) => setTested(results => ({ ...results, [id]: outcome })),
  });

  if (!isLoaded) {
    return (
      <PageLayout title={t('aiModels.title')} tour="models-overview">
        {failure ? <NotRead failure={failure} onTryAgain={load} /> : <Spinner className="after-a-second" />}
      </PageLayout>
    );
  }

  const repair = (model: Model, state: ModelState) => {
    const connection = connectionOf(model);
    if (state.kind === 'signedOut' && connection.kind === 'plan') return address.signIn(model.id, SETUP_OF_PLAN[connection.plan]);
    setRepairing({ id: model.id, what: state.kind === 'noKey' || state.kind === 'keyRefused' ? 'key' : state.kind === 'noAddress' ? 'address' : 'settings' });
    if (address.openId !== model.id) address.openModel(model.id);
  };
  const saveOrder = async (moves: ReturnType<typeof changesOfMove>) => {
    const models = latestModels.current;
    const first = answersNewChats(models);
    moves.forEach(({ id, changes }) => change(id, changes));
    const [lead] = moves;
    const leader = models.find(({ id }) => id === lead?.id);
    if (lead?.changes.before && (lead.changes.before === models[0]?.id || lead.changes.before === first?.id) && leader && canAnswerChats(leader, models)) {
      await forgetLastAnswerer().catch(error => setFailed(reasonOf(error)));
    }
    await save();
    void flows.readAgain();
    void readAnswererAgain();
  };
  const move = (wanted: Move) => {
    void saveOrder(changesOfMove(models, wanted));
    return () => void saveOrder(changesBack(latestModels.current, models, wanted));
  };
  const moving = { view, folders, onMove: move };
  const duplicate = async ({ favorite: _starred, ...source }: Model) => {
    setFailed(undefined);
    const copy = { ...source, id: uuid(), displayName: t('models.duplicateName', { name: nameOfModel(source) }), credentialSourceId: source.id };
    const answer = await modelService.addModel(copy);
    if (!answer.success || !answer.model) { setFailed(answer.error ?? ''); return; }
    await load();
    address.openModel(answer.model.id);
  };
  const remove = (ids: readonly string[]) => {
    const next = rowAfter(rows, ({ id }) => ids.includes(id));
    setLast({ id: next?.id });
    setFocusId(next?.id);
    setAddedId(undefined);
    if (address.openId && ids.includes(address.openId)) address.leave();
    void deletion.remove(models.filter(({ id }) => ids.includes(id))).then(flows.readAgain);
  };
  const menuOf = (chosen: readonly Model[]): MoreMenuItem[] => {
    const ids = chosen.map(({ id }) => id);
    const [model, ...others] = chosen;
    const areAllStarred = chosen.every(({ favorite }) => favorite);
    const own = (): MoreMenuItem[] => [
      { key: 'settings', label: t('ui.list.allSettings'), onSelect: () => setSetupId(model.id) },
      ...(model.id === answerer?.id || !canAnswerChats(model, models) ? [] : [{ key: 'new-chats', label: t('aiModels.do.newChats'), onSelect: () => move({ ids, near: { id: models[0].id, side: 'above' } }) }]),
      ...(model.fallbackPolicy || model.id !== open?.id ? [] : [{ key: 'test', label: t('aiModels.do.test'), onSelect: test.openTest }]),
      ...(settings?.modelAccess?.quickChat === false || !canAnswerChats(model, models) ? [] : [{ key: 'chat', label: t('aiModels.do.chat'), href: newChatWithAi(model.id) }]),
      { key: 'agent', label: t('aiModels.do.agent'), onSelect: () => setAiOfAgent(model) },
      ...(model.fallbackPolicy ? [] : [{ key: 'duplicate', label: t('ui.list.duplicate'), onSelect: () => void duplicate(model) }]),
    ];
    return [
      ...(model && others.length === 0 ? own() : []),
      { key: 'star', label: t(areAllStarred ? 'ui.list.unstar' : 'ui.list.star'), onSelect: () => ids.forEach(id => change(id, { favorite: areAllStarred ? null : true })) },
      { key: 'delete', label: t('ui.list.delete'), onSelect: () => remove(ids) },
    ];
  };
  const openState = open && stateOf(open);
  const missingId = wanted ? undefined : address.openId;
  const isMissing = missingId !== undefined && !leaving.has(missingId);
  const draftChanged = (model: Model) => (next: ConnectionDraft | undefined) => setDraft(model.id, next && Object.keys(changesOf(next, model)).length > 0 ? next : undefined);
  const added = models.find(({ id }) => id === addedId);

  return (
    <PageLayout
      title={t('aiModels.title')}
      action={models.length > 0 && <MainButton data-tour="add-model" onClick={() => address.add()}>{t('aiModels.add')}</MainButton>}
      tour="models-overview"
    >
      <Box>
        <WaitingValues of={['ai', 'agent']} />
        {gone && (
          <Alert severity="warning" sx={{ mb: 2 }} onClose={forgetGone}>
            {t('aiModels.goneElsewhere', { name: nameOfModel(gone) })}
            <div><QuietButton onClick={() => setIsTrashOpen(true)}>{t('trash.recentlyDeleted')}</QuietButton></div>
          </Alert>
        )}
        <Failed reason={deletion.failed?.reason} onClose={deletion.forgetFailure}>{deletion.failed?.text}</Failed>
        <Failed reason={failed}>{t('models.saveFailed')}</Failed>
        {models.length === 0 && !isMissing ? (
          <EmptyState
            title={t('aiModels.empty')}
            action={<MainButton data-tour="add-model" onClick={() => address.add()}>{t('aiModels.add')}</MainButton>}
          />
        ) : (
          <ListAndDetails
            detailsOpen={wanted !== undefined || isMissing}
            suggested={open !== undefined}
            onBack={address.close}
            list={(
              <GroupedList
                {...moving}
                choosing={choosing}
                openId={isMissing ? undefined : open?.id}
                focusId={focusId}
                onFocused={onFocused}
                menuOf={menuOf}
                more={[{ key: 'deleted', label: t('trash.recentlyDeleted'), onSelect: () => setIsTrashOpen(true), onlyLooks: true }]}
                above={allRunHere && <Typography data-models-common-fact color="textSecondary" sx={{ px: 2, py: 1 }}>{t('aiModels.line.here')}</Typography>}
              >
                {(model, row) => {
                  const state = stateOf(model);
                  return (
                    <ModelRow
                      model={model}
                      name={lens.nameOf(model)}
                      answersNewChats={model.id === answerer?.id}
                      connection={connectionOf(model, models)}
                      state={state}
                      hideConnectionLine={allRunHere}
                      href={address.hrefOfModel(model.id)}
                      onRepair={() => { if (state) repair(model, state); }}
                      {...row}
                    />
                  );
                }}
              </GroupedList>
            )}
            details={isMissing ? <GoneHere key={missingId} kind="ai" id={missingId} onBack={load} /> : open && (
              <ModelDetails
                key={open.id}
                model={open}
                models={models}
                state={openState}
                problem={problems[open.id]}
                usedBy={usage && (usage[open.id] ?? [])}
                menu={(
                  <Stack direction="row" sx={{ flexShrink: 0 }}>
                    <CopyToTeamButton kind="model" itemId={open.id} itemName={nameOfModel(open)} />
                    <ItemMenu {...moving} item={open} name={nameOfModel(open)} menuOf={menuOf} link={{ kind: 'model', id: open.id }} />
                  </Stack>
                )}
                isTechnicalOpen={isTechnicalOpen}
                onTechnical={isOpen => { setRepairing(undefined); if (fromLink) address.openModel(open.id); setIsTechnicalOpen(isOpen); }}
                repairing={wanted && wantsRepair?.id === wanted.id ? wantsRepair : undefined}
                draft={drafts[open.id]}
                onDraft={draftChanged(open)}
                keyAnswer={keyAnswers[open.id]}
                onChange={changes => { setAddedId(undefined); change(open.id, changes); }}
                onSetup={() => setSetupId(open.id)}
                onSaveConnection={changes => saveConnection(open.id, changes)}
                onRepair={() => { if (openState) repair(open, openState); }}
                onTest={test.openTest}
                onRestored={() => void load()}
              />
            )}
          />
        )}
      </Box>
      {inSetup && (
        <ModelSetup
          key={inSetup.id}
          model={inSetup}
          models={models}
          problem={problems[inSetup.id]}
          draft={drafts[inSetup.id]}
          onDraft={draftChanged(inSetup)}
          keyAnswer={keyAnswers[inSetup.id]}
          onChange={changes => change(inSetup.id, changes)}
          onSaveConnection={changes => saveConnection(inSetup.id, changes)}
          onTest={test.openTest}
          onClose={() => setSetupId(undefined)}
        />
      )}
      <AddModelSheet
        at={address.addPage}
        found={found}
        models={models}
        signsIn={wanted && isSignInOf(address.addPage, wanted) ? wanted : undefined}
        onClose={address.closeAdd}
        onSignedIn={() => void load().then(() => { setTested({}); void found.readAgain(); address.closeAdd(); })}
        onAdded={id => void load().then(() => { void found.readAgain(); address.openModel(id); setFocusId(id); setAddedId(id); void checkKey(id); })}
      />
      <RecentlyDeletedDialog kind="model" open={isTrashOpen} onClose={() => { setIsTrashOpen(false); forgetGone(); }} onRestored={load} />
      {aiOfAgent && <MakeAgentDialog model={aiOfAgent} onClose={() => setAiOfAgent(undefined)} />}
      <Said>{added && t('aiModels.isConnected', { name: nameOfModel(added) })}</Said>
      {test.dialog}
      {deletion.question}
      <UndoToast
        items={[...deletion.toasts, ...undos]}
        onDismiss={id => { deletion.dismiss(id); setUndos(items => items.filter(item => item.id !== id)); }}
      />
    </PageLayout>
  );
}
