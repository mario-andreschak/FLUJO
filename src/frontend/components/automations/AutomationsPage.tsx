'use client';

import { useCallback, useState } from 'react';
import { Alert, Box, Stack } from '@mui/material';
import { v4 as uuid } from 'uuid';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useSetupServices } from '@/frontend/chat/setup/services';
import Spinner from '@/frontend/components/shared/Spinner';
import { GoneHere } from '@/frontend/components/trash/Gone';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { EmptyState, MainButton, MoreMenu, PageLayout, QuietButton, Reason, TabbedContent, UndoToast, type UndoToastItem } from '@/frontend/components/ui';
import NotRead, { MayBeOld } from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { plannedExecutionsService, type PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { whenText } from '@/frontend/utils/automationText';
import { copyOf, draftOf, newDraft } from './form/automationDraft';
import type { AutomationWork } from './form/AutomationForm';
import AutomationSheet from './form/AutomationSheet';
import ListTab from './page/ListTab';
import { AUTOMATION_VIEWS, useAutomationAddress } from './page/useAutomationAddress';
import { useAutomationNames } from './page/useAutomationNames';
import { stillWorks } from './page/StillWorks';
import { useAutomations } from './page/useAutomations';
import { useChangeSeveral } from './page/useChangeSeveral';
import { useRest } from './page/useRest';
import PlanTab from './plan/PlanTab';

const clearStartsOf = async (id: string) => {
  const answer = await plannedExecutionsService.clearStarts(id);
  if ('error' in answer) return answer;
  return answer.undoId ? { deleted: { trashId: answer.undoId, waitingStarts: answer.cleared } } : {};
};
const KINDS_IN_TRASH = ['automation', 'automation-starts'];
const idOf = ({ execution }: PlannedExecutionListEntry) => execution.id;
const nameOf = ({ execution }: PlannedExecutionListEntry) => execution.name;

/** Work that starts by itself: as a list, over a day, and as a map of what starts what. */
export default function AutomationsPage() {
  const i18n = useI18n();
  const { t, tp } = i18n;
  const address = useAutomationAddress();
  const { entries, paused, goesOnAt, at, timezone, failure, load, save, change, refused, forgetRefusal, setPaused, pauseInDoubt } = useAutomations();
  const { agents, names } = useAutomationNames(entries, timezone);
  const rest = useRest(entries, change);
  const changeOrSwitchOn: typeof change = (ids, changes) => changes.enabled ? rest.switchOn(ids) : change(ids, changes);
  const several = useChangeSeveral(entries, changeOrSwitchOn);
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  /** The id the next new automation gets, so its form can show its address before it is saved. */
  const [newId, setNewId] = useState(() => uuid());
  const [left, setLeft] = useState<readonly AutomationWork[]>([]);
  const [resumed, setResumed] = useState<AutomationWork>();
  const deletion = useDeletion({
    idOf, nameOf, kinds: ['automation'], kindOf: () => 'automation', stillOf: stillWorks,
    countText: count => tp('agents.package.plannedExecutions', count), severalText: count => tp('automations.page.deletedSeveral', count),
    failedText: t('trash.deleteFailed'), reload: load,
    onBack: ([first]) => address.openMade(first),
  });
  const clearing = useDeletion({
    idOf, nameOf, deleteOne: clearStartsOf, failedText: t('automations.page.startsNotCleared'), reload: load,
  });

  const { editId, isAdding, copyOf: sourceId, openId } = address;
  useResetOnChange(isAdding || editId !== undefined, isOpen => {
    if (isOpen) return;
    setResumed(undefined);
    setNewId(uuid());
  });
  const { newChat } = useSetupServices();
  const { value: usual } = useReading(isAdding && !sourceId ? newId : null, () => newChat());
  const find = (id: string | undefined) => entries?.find(({ execution }) => execution.id === id)?.execution;
  const workOf = (): AutomationWork | undefined => {
    if (editId) {
      if (resumed?.id === editId) return resumed;
      const execution = find(editId);
      return execution && { id: editId, isSaved: true, source: execution, draft: draftOf(execution) };
    }
    if (!isAdding || !entries) return undefined;
    if (resumed && !resumed.isSaved) return resumed;
    const source = find(sourceId);
    if (sourceId && !source) return undefined;
    if (source) return { id: newId, isSaved: false, source, draft: copyOf(source, t('automations.page.copyName', { name: source.name })) };
    return usual && { id: newId, isSaved: false, draft: newDraft(usual), usualId: usual.answerer?.id };
  };
  const work = workOf();
  const whenOf = useCallback((id: string) => {
    const execution = entries?.find(entry => entry.execution.id === id)?.execution;
    return execution && whenText(execution.trigger, i18n, names);
  }, [entries, i18n, names]);
  const entryOf = (id: string) => entries?.find(entry => entry.execution.id === id);
  const whoOf = (id: string) => {
    const entry = entryOf(id);
    return entry && names.runs(entry.execution);
  };

  const forgetLeft = useCallback((id: string) => setLeft(works => works.filter(unsaved => unsaved.id !== id)), []);
  const leave = useCallback((unsaved: AutomationWork) => {
    forgetLeft(unsaved.id);
    setLeft(works => [...works, unsaved]);
  }, [forgetLeft]);
  const goOn = (unsaved: AutomationWork) => {
    forgetLeft(unsaved.id);
    setResumed(unsaved);
    if (unsaved.isSaved) address.edit(unsaved.id);
    else address.add();
  };
  const remove = (ids: readonly string[]) => {
    if (openId && ids.includes(openId)) address.leaveDetails();
    void deletion.remove(entries?.filter(({ execution }) => ids.includes(execution.id)) ?? []);
  };
  const saved = (id: string) => {
    if (editId) address.closeForm();
    else address.openMade(id);
  };

  const add = <MainButton data-tour="add-execution" onClick={() => address.add()}>{t('automations.page.add')}</MainButton>;
  const canPauseAll = Boolean(entries?.length) && !paused;
  const pauseAll = () => void setPaused(true);
  const pageActions = (
    <>
      <Box sx={{ display: { xs: 'none', sm: 'block' }, visibility: canPauseAll ? 'visible' : 'hidden' }}>
        <QuietButton changes disabled={!canPauseAll} onClick={pauseAll}>{t('automations.page.pauseAll')}</QuietButton>
      </Box>
      {add}
      <Box sx={{ display: { xs: 'block', sm: 'none' }, width: 40 }}>
        <MoreMenu
          label={t('ui.list.moreFor', { name: t('automations.page.title') })}
          items={canPauseAll ? [{ key: 'pause', label: t('automations.page.pauseAll'), onSelect: pauseAll }] : []}
        />
      </Box>
    </>
  );
  const isGone = entries && [editId, sourceId].some(id => id && !entries.some(({ execution }) => execution.id === id));
  const { view } = address;
  const working = paused && entries && stillWorks(entries);
  const toasts: UndoToastItem[] = left.map(unsaved => ({ id: unsaved.id, message: t('automations.form.left'), onUndo: () => goOn(unsaved) }));

  const list = () => {
    if (!entries) {
      return failure ? <NotRead failure={failure} onTryAgain={load} /> : <Spinner />;
    }
    if (entries.length === 0 && openId) return <GoneHere key={openId} kind="automation" id={openId} onBack={load} />;
    if (entries.length === 0) {
      return (
        <Stack sx={{ alignItems: 'center' }}>
          <EmptyState title={t('automations.page.empty')} action={null} />
          <QuietButton onClick={() => setIsTrashOpen(true)}>{t('trash.recentlyDeleted')}</QuietButton>
        </Stack>
      );
    }
    return (
      <ListTab
        entries={entries}
        at={at}
        names={names}
        address={address}
        onChange={(ids, changes) => void (changes.enabled === false ? rest.switchOff(ids) : changeOrSwitchOn(ids, changes))}
        onChangeSeveral={(ids, wanted) => 'enabled' in wanted && !wanted.enabled ? void rest.switchOff(ids) : several.changeSeveral(ids, wanted)}
        onPause={rest.pause}
        onDelete={remove}
        onClearStarts={entry => void clearing.remove([entry])}
        onRecentlyDeleted={() => setIsTrashOpen(true)}
        onRan={() => void load()}
        onRestored={load}
      />
    );
  };

  return (
    <PageLayout
      title={t('automations.page.title')}
      action={pageActions}
    >
      <Box>
        <TabbedContent
          label={t('automations.page.title')}
          tabs={AUTOMATION_VIEWS.map(key => ({ key, label: t(`automations.page.tab.${key}`) }))}
          selected={view}
          onSelect={address.showView}
        >
          <Box sx={{ pt: 2, '& > .MuiAlert-root': { mb: 2 } }}>
            {paused && (
              <Alert severity="info" action={<QuietButton changes size="small" onClick={() => void setPaused(false)}>{t('automations.page.goOn')}</QuietButton>}>
                {goesOnAt
                  ? t('automations.page.pausedForMonth', { date: i18n.formatDate(goesOnAt, { day: 'numeric', month: 'long' }) })
                  : t('automations.page.paused')}
                {working && <Box sx={{ mt: 0.5 }}>{working}</Box>}
              </Alert>
            )}
            {pauseInDoubt !== undefined && (
              <Alert severity="warning" action={<QuietButton changes size="small" onClick={() => void setPaused(pauseInDoubt)}>{t('common.tryAgain')}</QuietButton>}>
                {t(pauseInDoubt ? 'automations.page.pauseInDoubt' : 'automations.page.goOnInDoubt')}
              </Alert>
            )}
            {Boolean(failure) && entries && <MayBeOld failure={failure} onTryAgain={load} />}
            {isGone && <Alert severity="info" onClose={address.closeForm}>{t('magicLink.notFound')}</Alert>}
            <Failed reason={deletion.failed?.reason} onClose={deletion.forgetFailure}>{deletion.failed?.text}</Failed>
            <Failed reason={clearing.failed?.reason} onClose={clearing.forgetFailure}>{clearing.failed?.text}</Failed>
            {refused !== undefined && (
              <Alert severity="error" onClose={forgetRefusal}>
                <Reason says={t('automations.page.notChanged')}>{refused}</Reason>
              </Alert>
            )}
            {view === 'list' && list()}
            {(view === 'day' || view === 'map') && (
              <PlanTab view={view} day={address.day} onDay={address.showDay} openId={openId} onOpen={address.open} onFollow={address.showOnMap} onList={() => address.showView('list')} entryOf={entryOf} names={names} onPause={rest.pause} whenOf={whenOf} whoOf={whoOf} />
            )}
          </Box>
        </TabbedContent>
      </Box>
      <AutomationSheet
        work={work}
        agents={agents}
        timezone={timezone}
        save={save}
        onLeft={leave}
        onSaved={saved}
        onCancel={address.closeForm}
      />
      <RecentlyDeletedDialog kind={KINDS_IN_TRASH} open={isTrashOpen} onClose={() => setIsTrashOpen(false)} onRestored={load} />
      {deletion.question}
      <UndoToast
        items={[...deletion.toasts, ...clearing.toasts, ...rest.toasts, ...several.toasts, ...toasts]}
        onDismiss={id => { forgetLeft(id); deletion.dismiss(id); clearing.dismiss(id); rest.dismiss(id); several.dismiss(id); }}
      />
    </PageLayout>
  );
}
