'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { v4 as uuid } from 'uuid';
import { freeName } from '@/frontend/chat/setup/connecting';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import { useAfterMachineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import { useModelTest } from '@/frontend/components/models/list/useModelTest';
import Spinner from '@/frontend/components/shared/Spinner';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { EmptyState, ListAndDetails, MainButton, PageHead, QuietButton, UndoToast, type UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import type { DetectedSubscription } from '@/shared/types/model/subscriptions';
import { collectFolders } from '@/utils/shared/cardGrouping';
import { modelUsage } from '@/utils/shared/whereUsed';
import AddModelSheet from './AddModelSheet';
import { ChosenBar, ListTools } from './ListTools';
import { MakeAgentDialog, StartChatDialog } from './ModelChatDialogs';
import ModelDetails from './ModelDetails';
import { connectionLine, connectionOf } from './modelFacts';
import ModelList from './ModelList';
import ModelMenu, { type ModelActions } from './ModelMenu';
import { MODEL_VIEWS, folderOf, nameOfModel, placedNextTo, sectionsOf, type ModelView } from './modelOrder';
import { useModelStates, type ModelState } from './modelState';
import { useAskFlujoModels } from './useAskFlujoModels';
import { useModelAddress } from './useModelAddress';
import { useModelDeletion } from './useModelDeletion';
import { useModels } from './useModels';

const NO_SIGN_INS: DetectedSubscription[] = [];
const SETUP_OF_PLAN = { claude: 'claude-subscription', chatgpt: 'codex-subscription', google: 'antigravity-cli' } as const;

const loadFlows = () => flowService.loadFlows();

/** The AIs chats and agents use: the list on the left, the open one on the right. */
export default function AiModelsPage() {
  const i18n = useI18n();
  const { t, formatNumber } = i18n;
  const { settings } = useStorage();
  const address = useModelAddress();
  const { models, isLoaded, loadFailed, problems, load, save, change, saveNow } = useModels();
  useAfterMachineChangeUndone('model', load);
  const { subscriptions } = useSetupServices();
  const found = useLoaded(subscriptions, 'found');
  const flows = useLoaded(loadFlows, 'flows');
  const [tested, setTested] = useState<Record<string, boolean>>({});
  const stateOf = useModelStates(found.value ?? NO_SIGN_INS, tested);
  const deletion = useModelDeletion({ save, reload: load });
  const [undos, setUndos] = useState<UndoToastItem[]>([]);
  const [failed, setFailed] = useState<string>();
  const [search, setSearch] = useState('');
  const [savedView, setView] = useUiPreference<ModelView>('flujo-ui:models:view', 'order');
  const view = MODEL_VIEWS.includes(savedView) ? savedView : 'order';
  const [isTechnicalOpen, setIsTechnicalOpen] = useUiPreference('flujo-ui:advanced:model-form', false);
  const [keyFor, setKeyFor] = useState<string>();
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [dialog, setDialog] = useState<{ kind: 'chat' | 'agent'; model: Model }>();

  // FLUJO adds a found sign-in by itself while it has no AI at all, so look again once the search is over.
  const hasNone = isLoaded && models.length === 0;
  useEffect(() => {
    if (hasNone && found.value?.length) void load();
  }, [hasNone, found.value, load]);

  const sections = useMemo(() => {
    const wanted = search.trim().toLowerCase();
    const shown = wanted ? models.filter(model => [nameOfModel(model), model.name, connectionLine(connectionOf(model, models), { t })]
      .some(text => text.toLowerCase().includes(wanted))) : models;
    return sectionsOf(shown, view, {
      connectionOf: model => connectionLine(connectionOf(model, models), { t }),
      sizeOf: ({ contextWindow }) => contextWindow ? t('aiModels.size', { count: formatNumber(contextWindow, { notation: 'compact' }) }) : t('aiModels.sizeUnknown'),
    });
  }, [models, search, view, t, formatNumber]);
  const usage = useMemo(() => flows.value && modelUsage(flows.value, [...models]), [flows.value, models]);
  const folders = useMemo(() => collectFolders([...models], folderOf), [models]);

  const wanted = models.find(({ id }) => id === address.openId);
  const open = wanted ?? sections[0]?.models[0];

  const changeForPerson = useCallback((model: Model, changes: ModelChanges) => {
    const before = Object.fromEntries(Object.keys(changes).map(field => [field, model[field as keyof Model] ?? null]));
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
  }, [change, t]);
  useAskFlujoModels({ models, search, open: wanted, onChange: changeForPerson });

  const test = useModelTest(open ?? null, (id, works) => setTested(results => ({ ...results, [id]: works })));

  if (!isLoaded) {
    if (!loadFailed) return <Spinner />;
    return <EmptyState title={t('models.error.description')} action={<QuietButton onClick={() => void load()}>{t('common.tryAgain')}</QuietButton>} />;
  }

  const repair = (model: Model, state: ModelState) => {
    const connection = connectionOf(model);
    if (state.kind === 'signedOut' && connection.kind === 'plan') return address.add(SETUP_OF_PLAN[connection.plan]);
    if (state.kind === 'noKey') setKeyFor(model.id);
    else setIsTechnicalOpen(true);
    address.openModel(model.id);
  };
  const duplicate = async ({ favorite: _starred, ...source }: Model) => {
    const copy = { ...source, id: uuid(), displayName: freeName(t('models.duplicateName', { name: nameOfModel(source) }), models), credentialSourceId: source.id };
    const answer = await modelService.addModel(copy);
    if (!answer.success || !answer.model) { setFailed(answer.error ?? t('models.saveFailed')); return; }
    await load();
    address.openModel(answer.model.id);
  };
  const remove = (ids: readonly string[]) => {
    if (address.openId && ids.includes(address.openId)) address.close();
    void deletion.remove(models.filter(({ id }) => ids.includes(id)));
  };
  const actionsOf = (model: Model): ModelActions => {
    const rows = sections.flatMap(({ models: items }) => items);
    const at = rows.findIndex(({ id }) => id === model.id);
    const move = (target: Model | undefined, side: 'above' | 'below') =>
      view === 'order' && target ? () => change(model.id, placedNextTo(models, model, target, side)) : undefined;
    return {
      useForNewChats: model.id === models[0].id ? undefined : () => change(model.id, { before: models[0].id }),
      moveUp: move(rows[at - 1], 'above'),
      moveDown: move(rows[at + 1], 'below'),
      test: model.fallbackPolicy ? undefined : test.openTest,
      startChat: settings?.modelAccess?.quickChat === false || materializeFallbackPolicy(model, [...models]).supportsTools === false
        ? undefined : () => setDialog({ kind: 'chat', model }),
      makeAgent: () => setDialog({ kind: 'agent', model }),
      duplicate: model.fallbackPolicy ? undefined : () => void duplicate(model),
      star: () => change(model.id, { favorite: model.favorite ? null : true }),
      setFolder: folder => change(model.id, { folder: folder ?? null }),
      remove: () => remove([model.id]),
    };
  };
  const select = (model: Model) => {
    if (!chosen) { setKeyFor(undefined); address.openModel(model.id); return; }
    const next = new Set(chosen);
    if (!next.delete(model.id)) next.add(model.id);
    setChosen(next);
  };
  const changeChosen = (changes: ModelChanges) => chosen?.forEach(id => change(id, changes));
  const openState = open && stateOf(open);
  const problemText = failed ?? deletion.failed ?? (address.openId && !wanted ? t('magicLink.notFound') : undefined);

  return (
    <>
      <PageHead
        title={t('aiModels.title')}
        description={t('aiModels.lead')}
        action={models.length > 0 && <MainButton data-tour="add-model" onClick={() => address.add()}>{t('aiModels.add')}</MainButton>}
      />
      <Box sx={{ mt: 3 }}>
        {problemText && (
          <Alert severity="error" sx={{ mb: 2 }} onClose={address.openId && !wanted ? address.close : () => { setFailed(undefined); deletion.forgetFailure(); }}>
            {problemText}
          </Alert>
        )}
        {models.length === 0 ? (
          <EmptyState
            title={t('aiModels.empty')}
            action={<MainButton data-tour="add-model" onClick={() => address.add()}>{t('aiModels.add')}</MainButton>}
          />
        ) : (
          <ListAndDetails
            detailsOpen={wanted !== undefined}
            suggested={open !== undefined}
            onBack={address.close}
            list={(
              <>
                <ListTools
                  search={search}
                  onSearch={setSearch}
                  view={view}
                  onView={setView}
                  onChooseSeveral={() => setChosen(new Set())}
                  onRecentlyDeleted={() => setIsTrashOpen(true)}
                />
                {sections.length === 0 && <Typography color="textSecondary" sx={{ px: 2, py: 3 }}>{t('aiModels.nothingFound')}</Typography>}
                <ModelList
                  key={`${view}:${search}`}
                  sections={sections}
                  models={models}
                  openId={open?.id}
                  chosen={chosen}
                  stateOf={stateOf}
                  hrefOf={({ id }) => address.hrefOfModel(id)}
                  canMove={view === 'order' && !search.trim()}
                  onSelect={select}
                  onRepair={repair}
                  onMove={(model, changes) => change(model.id, changes)}
                />
                {chosen && (
                  <ChosenBar
                    count={chosen.size}
                    folders={folders}
                    onStar={() => changeChosen({ favorite: true })}
                    onFolder={folder => changeChosen({ folder: folder ?? null })}
                    onDelete={() => { remove([...chosen]); setChosen(undefined); }}
                    onDone={() => setChosen(undefined)}
                  />
                )}
              </>
            )}
            details={open && (
              <ModelDetails
                key={open.id}
                model={open}
                models={models}
                state={openState}
                problem={problems[open.id]}
                usedBy={usage && (usage[open.id] ?? [])}
                menu={<ModelMenu model={open} folders={folders} actions={actionsOf(open)} />}
                isTechnicalOpen={isTechnicalOpen}
                onTechnical={isOpen => { setKeyFor(undefined); setIsTechnicalOpen(isOpen); }}
                isEnteringKey={keyFor === open.id}
                onChange={changes => change(open.id, changes)}
                onSaveConnection={changes => saveNow(open.id, changes)}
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
        onClose={address.close}
        onAdded={id => void load().then(() => { found.readAgain(); address.openModel(id); })}
      />
      <RecentlyDeletedDialog kind="model" open={isTrashOpen} onClose={() => setIsTrashOpen(false)} onRestored={load} />
      {dialog?.kind === 'chat' && <StartChatDialog model={dialog.model} onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'agent' && <MakeAgentDialog model={dialog.model} onClose={() => setDialog(undefined)} />}
      {test.dialog}
      <UndoToast
        items={[...deletion.toasts, ...undos]}
        onDismiss={id => { deletion.dismiss(id); setUndos(items => items.filter(item => item.id !== id)); }}
      />
    </>
  );
}
