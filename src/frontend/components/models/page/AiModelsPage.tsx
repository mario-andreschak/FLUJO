'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import WaitingValues from '@/frontend/components/shared/values/WaitingValues';
import { v4 as uuid } from 'uuid';
import { newChatWithAi } from '@/frontend/utils/chatAddresses';
import { Failed } from '@/frontend/chat/setup/Failed';
import { reasonOf } from '@/frontend/utils/request';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { useReading } from '@/frontend/hooks/useReading';
import { useAfterMachineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import { useModelTest } from '@/frontend/components/models/list/useModelTest';
import Spinner from '@/frontend/components/shared/Spinner';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { EmptyState, ListAndDetails, ListTools, MainButton, PageLayout, QuietButton, Said, UndoToast, type UndoToastItem } from '@/frontend/components/ui';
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
import { modelUsage } from '@/utils/shared/whereUsed';
import AddModelSheet, { isSignInOf } from './AddModelSheet';
import { changesOf } from './connectionDraft';
import ChosenModels from './ChosenModels';
import MakeAgentDialog from './MakeAgentDialog';
import ModelDetails, { type Repairing } from './ModelDetails';
import { connectionLine } from './modelFacts';
import { connectionOf } from '@/shared/types/model/connection';
import ModelList from './ModelList';
import ModelMenu, { type ModelActions } from './ModelMenu';
import MoveSheet from './MoveSheet';
import { MODEL_VIEWS, folderOf, nameOfModel, neighbourOf, placedNextTo, sectionsOf, type ModelView } from './modelOrder';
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
  const { ai: answerer, readAgain: readAnswererAgain } = useNewChatAi(models, flows.value ?? NO_AGENTS);
  const [undos, setUndos] = useState<UndoToastItem[]>([]);
  const [failed, setFailed] = useState<string>();
  const [search, setSearch] = useState('');
  const [savedView, setView] = useUiPreference<ModelView>('flujo-ui:models:view', 'order');
  const view = MODEL_VIEWS.includes(savedView) ? savedView : 'order';
  const [isTechnicalOpen, setIsTechnicalOpen] = useUiPreference('flujo-ui:advanced:model-form', false);
  const [repairing, setRepairing] = useState<Repairing>();
  const savedStateOf = useModelStates(known, found.value ?? NO_SIGN_INS, tested);
  const stateOf = (model: Model): ModelState | undefined => {
    const state = savedStateOf(model);
    return drafts[model.id] && !isBroken(state) ? { kind: 'unsaved' } : state;
  };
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
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [aiOfAgent, setAiOfAgent] = useState<Model>();
  const [movingId, setMovingId] = useState<string>();
  const [addedId, setAddedId] = useState<string>();

  // FLUJO adds a found sign-in by itself while it has no AI at all, so look again once the search is over.
  const hasNone = isLoaded && models.length === 0;
  useEffect(() => {
    if (hasNone && found.value?.length) void load();
  }, [hasNone, found.value, load]);

  const allRunHere = models.length > 0 && models.every(model => connectionOf(model, models).kind === 'here');
  const sections = useMemo(() => {
    const wanted = search.trim().toLowerCase();
    const shown = wanted ? models.filter(model => [nameOfModel(model), model.name, connectionLine(connectionOf(model, models), { t })]
      .some(text => text.toLowerCase().includes(wanted))) : models;
    return sectionsOf(shown, view, {
      connectionOf: model => connectionLine(connectionOf(model, models), { t }),
      sizeOf: ({ contextWindow }) => contextWindow ? t('aiModels.size', { count: formatNumber(contextWindow, { notation: 'compact' }) }) : t('aiModels.sizeUnknown'),
    });
  }, [models, search, view, t, formatNumber]);
  const usage = useMemo(
    () => flows.value && modelUsage(flows.value, models, withMemory.value, automations.value),
    [flows.value, models, withMemory.value, automations.value],
  );
  const folders = useMemo(() => collectFolders([...models], folderOf), [models]);

  const wanted = models.find(({ id }) => id === address.openId);
  // What is open beside the list stays open while a new name or place moves its row. Once it is gone, the next one opens.
  const [last, setLast] = useState<{ id?: string; nextId?: string }>({});
  const rows = useMemo(() => sections.flatMap(({ models: items }) => items), [sections]);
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
  useAskFlujoModels({ models, search, open: wanted, onChange: changeForPerson });

  const fromLink = useMemo((): Repairing | undefined => (
    address.leadsToKey && address.openId !== undefined ? { id: address.openId, what: 'key' } : undefined
  ), [address.leadsToKey, address.openId]);
  const wantsRepair = repairing ?? fromLink;

  const test = useModelTest(open ?? null, {
    isUnsaved: open !== undefined && drafts[open.id] !== undefined,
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
  const move = async (model: Model, changes: ModelChanges) => {
    const first = answersNewChats(models);
    change(model.id, changes);
    if ((changes.before === models[0]?.id || changes.before === first?.id) && canAnswerChats(model, models)) {
      await forgetLastAnswerer().catch(error => setFailed(reasonOf(error)));
    }
    await save();
    void flows.readAgain();
    void readAnswererAgain();
  };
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
  const actionsOf = (model: Model): ModelActions => {
    const step = (direction: -1 | 1) => {
      const target = view === 'order' ? neighbourOf(sections, model, direction) : undefined;
      return target && (() => void move(model, placedNextTo(models, model, target, direction < 0 ? 'above' : 'below')));
    };
    return {
      useForNewChats: model.id === answerer?.id || !canAnswerChats(model, models) ? undefined : () => void move(model, { before: models[0].id }),
      moveUp: step(-1),
      moveDown: step(1),
      moveTo: view === 'order' && models.length > 1 ? () => setMovingId(model.id) : undefined,
      test: model.fallbackPolicy ? undefined : test.openTest,
      chatHref: settings?.modelAccess?.quickChat === false || !canAnswerChats(model, models)
        ? undefined : newChatWithAi(model.id),
      makeAgent: () => setAiOfAgent(model),
      duplicate: model.fallbackPolicy ? undefined : () => void duplicate(model),
      star: () => change(model.id, { favorite: model.favorite ? null : true }),
      setFolder: folder => change(model.id, { folder: folder ?? null }),
      remove: () => remove([model.id]),
    };
  };
  const select = (model: Model) => {
    setFailed(undefined);
    if (!chosen) { setRepairing(undefined); address.openModel(model.id); return; }
    const next = new Set(chosen);
    if (!next.delete(model.id)) next.add(model.id);
    setChosen(next);
  };
  const changeChosen = (changes: ModelChanges) => chosen?.forEach(id => change(id, changes));
  const chosenModels = models.filter(({ id }) => chosen?.has(id));
  const openState = open && stateOf(open);
  const missingId = wanted ? undefined : address.openId;
  const moving = models.find(({ id }) => id === movingId);
  const isMissing = missingId !== undefined && !leaving.has(missingId);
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
              <>
                <ListTools
                  search={search}
                  found={rows.length}
                  onSearch={setSearch}
                  view={view}
                  views={MODEL_VIEWS.map(key => ({ key, label: t(`aiModels.view.${key}`) }))}
                  onView={setView}
                  more={[
                    { key: 'several', label: t('ui.list.chooseSeveral'), onSelect: () => setChosen(new Set()) },
                    { key: 'deleted', label: t('trash.recentlyDeleted'), onSelect: () => setIsTrashOpen(true), onlyLooks: true },
                  ]}
                />
                {sections.length === 0 && <Typography color="textSecondary" sx={{ px: 2, py: 3 }}>{t('aiModels.nothingFound')}</Typography>}
                {allRunHere && sections.length > 0 && <Typography data-models-common-fact color="textSecondary" sx={{ px: 2, py: 1 }}>{t('aiModels.line.here')}</Typography>}
                <ModelList
                  key={view}
                  sections={sections}
                  models={models}
                  openId={isMissing ? undefined : open?.id}
                  answererId={answerer?.id}
                  focusId={focusId}
                  onFocused={onFocused}
                  chosen={chosen}
                  stateOf={stateOf}
                  hideConnectionLine={allRunHere}
                  hrefOf={({ id }) => address.hrefOfModel(id)}
                  canMove={view === 'order' && !search.trim()}
                  onSelect={select}
                  onRepair={repair}
                  onMove={(model, changes) => void move(model, changes)}
                />
                {chosen && (
                  <ChosenModels
                    count={chosen.size}
                    folders={folders}
                    areStarred={chosenModels.every(({ favorite }) => favorite)}
                    onAll={rows.every(({ id }) => chosen.has(id)) ? undefined : () => setChosen(new Set([...chosen, ...rows.map(({ id }) => id)]))}
                    onStar={() => changeChosen({ favorite: chosenModels.every(({ favorite }) => favorite) ? null : true })}
                    onFolder={folder => changeChosen({ folder: folder ?? null })}
                    onDelete={() => { remove([...chosen]); setChosen(undefined); }}
                    onDone={() => setChosen(undefined)}
                  />
                )}
              </>
            )}
            details={isMissing ? <GoneHere key={missingId} kind="ai" id={missingId} onBack={load} /> : open && (
              <ModelDetails
                key={open.id}
                model={open}
                models={models}
                state={openState}
                problem={problems[open.id]}
                usedBy={usage && (usage[open.id] ?? [])}
                menu={<ModelMenu model={open} folders={folders} actions={actionsOf(open)} />}
                isTechnicalOpen={isTechnicalOpen}
                onTechnical={isOpen => { setRepairing(undefined); if (fromLink) address.openModel(open.id); setIsTechnicalOpen(isOpen); }}
                repairing={wanted && wantsRepair?.id === wanted.id ? wantsRepair : undefined}
                draft={drafts[open.id]}
                onDraft={next => setDraft(open.id, next && Object.keys(changesOf(next, open)).length > 0 ? next : undefined)}
                keyAnswer={keyAnswers[open.id]}
                onChange={changes => { setAddedId(undefined); change(open.id, changes); }}
                onSaveConnection={changes => saveConnection(open.id, changes)}
                onRepair={() => { if (openState) repair(open, openState); }}
                onTest={test.openTest}
                onRestored={() => void load()}
              />
            )}
          />
        )}
      </Box>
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
      {moving && (
        <MoveSheet
          model={moving}
          models={models}
          onMove={target => {
            setMovingId(undefined);
            changeForPerson(moving, placedNextTo(models, moving, target, 'below'));
            void save().then(() => { void flows.readAgain(); void readAnswererAgain(); });
          }}
          onClose={() => setMovingId(undefined)}
        />
      )}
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
