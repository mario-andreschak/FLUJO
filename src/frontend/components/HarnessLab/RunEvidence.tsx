'use client';

import { Alert, Box, LinearProgress, Stack, Typography } from '@mui/material';
import { Fold, MainButton, MoreMenu, QuietButton, Section, StatusLabel, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { HarnessRunView } from '@/shared/types/harness';
import ExampleRow from './ExampleRow';
import { reasonKey } from './harnessApi';
import ProblemNote from './ProblemNote';
import { percent, runState, useVersionName } from './runWords';
import WrittenText from './WrittenText';

export type RunAction = 'pause' | 'continue' | 'cancel' | 'promote';

interface RunProps {
  run: HarnessRunView;
  modelName: string;
  inUse: boolean;
  busy: boolean;
  workspace: string;
  onNew: () => void;
  onAction: (action: RunAction) => void;
  onAgain: () => void;
  onDelete: () => void;
}

export default function RunEvidence({ run, modelName, inUse, busy, workspace, onNew, onAction, onAgain, onDelete }: RunProps) {
  const { t } = useI18n();
  const versionName = useVersionName(run);
  const better = run.candidates.find(candidate => candidate.id === run.selectedId && candidate.id !== 'baseline');
  return (
    <Section title={run.input.name} action={<QuietButton size="small" onClick={onNew}>{t('harness.new')}</QuietButton>}>
      <Stack spacing={2}>
        <WhereItStands run={run} modelName={modelName} />
        <RunButtons run={run} busy={busy} workspace={workspace} onAction={onAction} onAgain={onAgain} onDelete={onDelete} />
        {inUse && <Typography variant="body2" color="textSecondary">{t('harness.used.help')}</Typography>}
        {better && (
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
            {[{ id: 'baseline', prompt: run.input.basePrompt }, better].map(version => (
              <Box key={version.id} sx={{ flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontWeight: 570 }}>{versionName(version.id)}</Typography>
                <WrittenText>{version.prompt}</WrittenText>
              </Box>
            ))}
          </Stack>
        )}
        <Box>
          <Typography variant="h3" component="h3" sx={{ mb: 0.5 }}>{t('harness.examples')}</Typography>
          {run.examples.map(example => <ExampleRow key={example.id} run={run} example={example} workspace={workspace} />)}
        </Box>
        {run.candidates.length > 1 && (
          <Fold title={t('harness.tries')}>
            {run.candidates.slice(1).map(candidate => (
              <Box key={candidate.id} sx={{ mb: 2 }}>
                <Typography sx={{ fontWeight: 570 }}>{versionName(candidate.id)} · {percent(Math.min(candidate.quality, candidate.compliance))}</Typography>
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{candidate.rationale}</Typography>
                <WrittenText>{candidate.prompt}</WrittenText>
              </Box>
            ))}
          </Fold>
        )}
        {run.lesson && <Alert severity="info"><Typography sx={{ fontWeight: 570 }}>{t('harness.lessons')}</Typography>{run.lesson}</Alert>}
      </Stack>
    </Section>
  );
}

function WhereItStands({ run, modelName }: Pick<RunProps, 'run' | 'modelName'>) {
  const { t, formatDate } = useI18n();
  const { state, label } = runState(run);
  const working = state === 'working';
  const { decision } = run;
  const seenBefore = run.seenBefore?.length;
  return (
    <>
      <Box>
        <StatusLabel state={state} label={t(label)} detail={run.used && t('harness.used')} />
        <Typography variant="body2" color="textSecondary">
          {t('harness.progress', { tried: run.candidates.reduce((sum, candidate) => sum + candidate.tried, 0), count: run.modelCallsStarted ?? 0 })} · {modelName}
        </Typography>
      </Box>
      {working && <LinearProgress aria-label={t('harness.state.working')} />}
      {working && run.waiting && (
        <Alert severity="info">
          {t(run.waiting.reason === 'plan' ? 'harness.waiting.plan' : 'harness.waiting.busy', { ai: run.waiting.ai ?? modelName, time: formatDate(run.waiting.until, { dateStyle: 'medium', timeStyle: 'short' }) })}
        </Alert>
      )}
      {working && !run.waiting && run.standIn && <Alert severity="info">{t('harness.standIn', { ...run.standIn })}</Alert>}
      {run.paused === 'real-tools' && <Alert severity="warning">{t('harness.paused.realTools')}</Alert>}
      {run.status === 'failed' && <ProblemNote problem={{ code: run.errorCode, details: run.error ?? '' }} />}
      {decision && (
        <Alert severity={decision.eligible ? 'success' : 'info'}>
          {decision.reasons.map(reason => { const key = reasonKey(reason); return key ? t(key) : reason; }).join(' ')}
          {decision.eligible && decision.checked !== undefined && ` ${t(decision.checked ? 'harness.proof.after' : 'harness.proof.afterNone', { count: decision.checked })}`}
        </Alert>
      )}
      {seenBefore ? <Alert severity="info">{t('harness.seenBefore', { count: seenBefore })}</Alert> : null}
    </>
  );
}

function RunButtons({ run, busy, workspace, onAction, onAgain, onDelete }: Omit<RunProps, 'modelName' | 'inUse' | 'onNew'>) {
  const { t } = useI18n();
  const working = run.status === 'pending' && !run.paused;
  const more: MoreMenuItem[] = [
    { key: 'export', label: t('harness.export'), href: withWorkspaceUrl(`/api/harness/${run.id}?download=1`, workspace) },
    { key: 'delete', label: t('harness.delete'), onSelect: onDelete },
  ];
  return (
    <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
      {run.decision?.eligible && !run.used && <MainButton disabled={busy} onClick={() => onAction('promote')}>{t(run.input.target ? 'harness.use' : 'harness.promote')}</MainButton>}
      {run.promotedFlowId && run.used && <QuietButton href={withWorkspaceUrl(`/flows?flow=${run.promotedFlowId}&mode=edit`, workspace)}>{t('harness.openAgent')}</QuietButton>}
      {working && <QuietButton disabled={busy} onClick={() => onAction('pause')}>{t('harness.pause')}</QuietButton>}
      {(run.paused || run.status === 'failed') && <MainButton disabled={busy} onClick={() => onAction('continue')}>{t('harness.continue')}</MainButton>}
      {run.status === 'pending' && <QuietButton disabled={busy} onClick={() => onAction('cancel')}>{t('harness.stop')}</QuietButton>}
      {run.status !== 'pending' && <QuietButton disabled={busy} onClick={onAgain}>{t('harness.again')}</QuietButton>}
      <MoreMenu label={t('ui.list.moreFor', { name: run.input.name })} items={more} />
    </Stack>
  );
}
