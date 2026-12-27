'use client';

import { useState } from 'react';
import { Box, IconButton, MenuItem, Stack, Tooltip, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { RecentlyDeletedDialog, TrashUndoToast } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import { Field, ItemRow, LongList, PageHead, QuietButton, Section, StatusLabel } from '@/frontend/components/ui';
import { IMPROVE_PAGE } from '@/frontend/components/ui/pageMargins';
import { useI18n } from '@/frontend/contexts/I18nContext';
import NewTest from './NewTest';
import ProblemNote from './ProblemNote';
import RunEvidence from './RunEvidence';
import TargetVersions from './TargetVersions';
import { runState } from './runWords';
import { useTests, type ImprovedStep } from './useTests';

/** The page of all tests, or with a step the tests of that step on the page of its agent. */
export default function ImproveAgents(step: Partial<ImprovedStep>) {
  const { t } = useI18n();
  const tests = useTests(step);
  const { saysDeleted } = useDeletedNotices();
  const isWholePage = !step.nodeId;

  return (
    <Stack spacing={4} sx={isWholePage ? IMPROVE_PAGE : { maxWidth: IMPROVE_PAGE.maxWidth }}>
      {isWholePage && <PageHead title={t('harness.title')} description={t('harness.description')} />}
      {tests.problem && <ProblemNote problem={tests.problem} onClose={tests.closeProblem} />}
      {tests.loading ? <Spinner /> : !isWholePage && !tests.option ? <Typography color="textSecondary">{t('harness.stepNotReady')}</Typography> : <TestsOfStep tests={tests} isWholePage={isWholePage} />}
      <TrashUndoToast notices={tests.deleted.map(({ trashId, name }) => ({ trashId, says: saysDeleted(name) }))} onClose={tests.closeDeleted} onRestored={tests.reload} />
    </Stack>
  );
}

type Tests = ReturnType<typeof useTests>;

function TestsOfStep({ tests, isWholePage }: { tests: Tests; isWholePage: boolean }) {
  const { t } = useI18n();
  const { option, models, profiles, targets, run, draft, busy, workspace } = tests;
  return (
    <>
      {isWholePage && (
        <Field select label={t('harness.target')} value={option?.id ?? ''} disabled={busy} slotProps={{ select: { displayEmpty: true } }} onChange={event => tests.choose(event.target.value)}>
          <MenuItem value="">{t('harness.scratch')}</MenuItem>
          {targets.map(item => <MenuItem key={item.id} value={item.id}>{item.label}</MenuItem>)}
        </Field>
      )}
      {option && (
        <TargetVersions key={option.id} option={option} profile={profiles.find(({ id }) => id === option.id)} models={models} busy={busy}
          onChange={action => void tests.change(action)} onExperiment={id => void tests.open(id)} />
      )}
      {run ? (
        <RunEvidence key={run.id} run={run} modelName={models.find(model => model.id === run.model.id)?.label ?? run.model.name}
          inUse={profiles.some(({ versions, activeVersionId }) => versions.some(version => version.id === activeVersionId && version.experimentId === run.id))}
          busy={busy} workspace={workspace} onNew={tests.closeRun} onAction={action => void tests.act(action)} onAgain={() => void tests.again()}
          onDelete={() => void tests.remove({ id: run.id, name: run.input.name })} />
      ) : draft && (
        <Section title={t('harness.new')}>
          <NewTest workspace={workspace} option={option} models={models} draft={draft} busy={busy} onChange={test => tests.write(test)} onStart={request => void tests.start(request)}
            onStartOver={tests.isBegun ? tests.startOver : undefined} onBringBack={tests.replaced && tests.bringBack} />
        </Section>
      )}
      <AllTests tests={tests} ownerId={isWholePage ? undefined : option?.id} />
    </>
  );
}

function AllTests({ tests, ownerId }: { tests: Tests; ownerId?: string }) {
  const { t, formatDate } = useI18n();
  const [showsDeleted, setShowsDeleted] = useState(false);
  const { runs, run, busy } = tests;
  return (
    <Section title={t('harness.history')} action={<QuietButton size="small" onClick={() => setShowsDeleted(true)}>{t('trash.recentlyDeleted')}</QuietButton>}>
      {runs.length === 0 && <Typography color="textSecondary">{t('harness.history.none')}</Typography>}
      <LongList items={runs} itemKey={({ id }) => id} first={Infinity}>
        {row => {
          const { state, label } = runState(row);
          return (
            <ItemRow
              roomy
              primary={row.name}
              secondary={[formatDate(row.createdAt, { dateStyle: 'medium', timeStyle: 'short' }), row.used ? t('harness.used') : row.eligible && t('harness.better')].filter(Boolean).join(' · ')}
              state={<StatusLabel state={state} label={t(label)} />}
              selected={row.id === run?.id}
              onSelect={() => void tests.open(row.id)}
              trailing={(
                <Tooltip title={t('harness.delete')}>
                  <IconButton disabled={busy} aria-label={t('harness.deleteOne', { name: row.name })} onClick={() => void tests.remove(row)}><ActionIcon.Delete fontSize="small" /></IconButton>
                </Tooltip>
              )}
            />
          );
        }}
      </LongList>
      {tests.hasOlder && <Box><QuietButton disabled={busy} onClick={() => void tests.showOlder()}>{t('harness.showOlder')}</QuietButton></Box>}
      {showsDeleted && <RecentlyDeletedDialog open kind="harness-run" ownerId={ownerId} onClose={() => setShowsDeleted(false)} onRestored={tests.reload} />}
    </Section>
  );
}
