'use client';

import { useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, LinearProgress, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { harnessUnprovenShare, type HarnessExampleEvidence, type HarnessRunRow, type HarnessRunView } from '@/shared/types/harness';
import { harnessRequest, problemOf, reasonKey, type Problem } from './harnessApi';
import ProblemNote from './ProblemNote';

export type RunAction = 'pause' | 'continue' | 'cancel' | 'promote';
const text = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;
const percent = (value: number) => `${Math.round(value * 100)}%`;

export function runStateKey(run: Pick<HarnessRunRow, 'status' | 'paused'>) {
  if (run.status !== 'pending') return `harness.state.${run.status}` as const;
  return run.paused ? run.paused === 'person' ? 'harness.state.paused' as const : 'harness.state.needsYou' as const : 'harness.state.working' as const;
}

function useVersionName(run: HarnessRunView) {
  const { t } = useI18n();
  return (id: string) => id === 'baseline' ? t('harness.now') : id === run.selectedId ? t('harness.better')
    : t('harness.try', { number: run.candidates.findIndex(candidate => candidate.id === id) });
}

function ExampleRow({ run, example, workspace }: { run: HarnessRunView; example: HarnessRunView['examples'][number]; workspace: string }) {
  const { t } = useI18n();
  const versionName = useVersionName(run);
  const [evidence, setEvidence] = useState<HarnessExampleEvidence>();
  const [problem, setProblem] = useState<Problem>();
  const [open, setOpen] = useState(false);
  const untestable = run.untestable?.[example.id];
  const stoppedOn = run.stoppedOn?.[example.id];
  const load = () => harnessRequest<HarnessExampleEvidence>(workspace, `/${run.id}?${new URLSearchParams({ example: example.id })}`)
    .then(found => { setEvidence(found); setProblem(undefined); }, cause => setProblem(problemOf(cause)));
  return <Box component="details" sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 2 }} onToggle={event => {
    const opened = (event.currentTarget as HTMLDetailsElement).open;
    setOpen(opened);
    if (opened) void load();
  }}>
    <Box component="summary" sx={{ cursor: 'pointer', ...text }}>
      {example.input.length > 160 ? `${example.input.slice(0, 160)}…` : example.input}
      <Typography variant="body2" color="text.secondary" component="div">
        {t(example.split === 'train' ? 'harness.train' : 'harness.holdout')}
        {untestable ? ` · ${t('harness.untestable', { tool: untestable.replace('::', ' · ') })}` : ''}
        {stoppedOn !== undefined && ` · ${t('harness.stoppedOn')}`}
        {example.before !== undefined && ` · ${t('harness.now')}: ${percent(example.before)}`}
        {example.after !== undefined && ` · ${t('harness.better')}: ${percent(example.after)}`}
      </Typography>
    </Box>
    <Stack spacing={2} sx={{ mt: 2 }}>
      {problem && <ProblemNote problem={problem} />}
      {open && !evidence && !problem && <CircularProgress size={20} aria-label={t('common.loading')} />}
      {stoppedOn && <Typography variant="body2" sx={text}>{stoppedOn}</Typography>}
      {evidence && evidence.case.input.length > 160 && <Typography variant="body2" sx={text}>{evidence.case.input}</Typography>}
      {evidence?.probes.map(probe => <Box key={probe.candidateId} sx={{ bgcolor: 'action.hover', borderRadius: 1, p: 2 }}>
        <Typography variant="subtitle2">{versionName(probe.candidateId)} · {percent(Math.min(probe.quality, probe.compliance))}</Typography>
        <Typography sx={text}>{probe.output}</Typography>
        {probe.missing.length > 0 && <Typography variant="body2">{t('harness.missing')}: {probe.missing.join(' · ')}</Typography>}
        {probe.violations.length > 0 && <Typography variant="body2">{t('harness.violations')}: {probe.violations.join(' · ')}</Typography>}
        {probe.evaluatorReason && <Typography variant="body2">{t('harness.judgement')}: {probe.evaluatorReason}</Typography>}
        {probe.toolTrace?.map((call, index) => <Typography variant="body2" color="text.secondary" key={index}>
          {call.name.replace('::', ' · ')}: {t(call.answeredBy ? `harness.answeredBy.${call.answeredBy}` : call.matched ? 'harness.answeredBy.recorded' : 'harness.answeredBy.nobody')}
        </Typography>)}
        <Box component="details" sx={{ mt: 1 }}>
          <Box component="summary" sx={{ cursor: 'pointer' }}>{t('harness.details')}</Box>
          <Typography variant="caption">{(probe.durationMs / 1000).toFixed(1)} s · {t('harness.tokenCount', { count: probe.tokens ?? '—' })}</Typography>
          {probe.systemPrompts?.map((prompt, index) => <Box component="pre" key={index} sx={{ ...text, font: 'inherit' }}>{prompt.nodeId}{'\n'}{prompt.text}</Box>)}
        </Box>
      </Box>)}
    </Stack>
  </Box>;
}

export default function RunEvidence({ run, modelName, inUse, busy, workspace, onAction, onAgain, onDelete }: {
  run: HarnessRunView; modelName: string; inUse: boolean; busy: boolean; workspace: string;
  onAction: (action: RunAction) => void; onAgain: () => void; onDelete: () => void;
}) {
  const { t, formatDate } = useI18n();
  const versionName = useVersionName(run);
  const working = run.status === 'pending' && !run.paused;
  const tried = run.candidates.reduce((sum, candidate) => sum + candidate.tried, 0);
  const better = run.candidates.find(candidate => candidate.id === run.selectedId && candidate.id !== 'baseline');
  const checked = run.decision?.checked;
  return <Stack spacing={2} sx={{ minWidth: 0 }}>
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
      <Typography component="h2" variant="h5" sx={text}>{run.input.name}</Typography>
      <Chip size="small" label={t(runStateKey(run))} color={run.paused === 'real-tools' ? 'warning' : run.status === 'failed' ? 'error' : run.status === 'completed' ? 'success' : 'default'} />
      {run.used && <Chip size="small" color="success" label={t('harness.used')} />}
    </Stack>
    {working && <LinearProgress aria-label={t('harness.state.working')} />}
    <Typography variant="body2" color="text.secondary">{t('harness.progress', { tried, count: run.modelCallsStarted ?? 0 })} · {modelName}</Typography>
    {working && run.waiting && <Alert severity="info">{t(run.waiting.reason === 'plan' ? 'harness.waiting.plan' : 'harness.waiting.busy',
      { time: formatDate(run.waiting.until, { dateStyle: 'medium', timeStyle: 'short' }) })}</Alert>}
    {run.paused === 'real-tools' && <Alert severity="warning">{t('harness.paused.realTools')}</Alert>}
    {run.status === 'failed' && <ProblemNote problem={{ code: run.errorCode, details: run.error ?? '' }} />}
    {run.decision && <Alert severity={run.decision.eligible ? 'success' : 'info'}>
      {run.decision.reasons.map(reason => { const key = reasonKey(reason); return key ? t(key) : reason; }).join(' ')}
      {run.decision.eligible && checked !== undefined && ` ${t(checked ? 'harness.proof.after' : 'harness.proof.afterNone', { count: checked, share: checked ? harnessUnprovenShare(checked) : 100 })}`}
    </Alert>}
    {Boolean(run.seenBefore?.length) && <Alert severity="info">{t('harness.seenBefore', { count: run.seenBefore!.length })}</Alert>}
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
      {run.decision?.eligible && !run.used && <Button variant="contained" disabled={busy} onClick={() => onAction('promote')}>{t(run.input.target ? 'harness.use' : 'harness.promote')}</Button>}
      {run.promotedFlowId && run.used && <Button component="a" href={withWorkspaceUrl(`/flows?flow=${run.promotedFlowId}&mode=edit`, workspace)}>{t('harness.openAgent')}</Button>}
      {working && <Button disabled={busy} onClick={() => onAction('pause')}>{t('harness.pause')}</Button>}
      {(run.paused || run.status === 'failed') && <Button variant="contained" disabled={busy} onClick={() => onAction('continue')}>{t('harness.continue')}</Button>}
      {run.status === 'pending' && <Button disabled={busy} onClick={() => onAction('cancel')}>{t('harness.stop')}</Button>}
      {run.status !== 'pending' && <Button disabled={busy} onClick={onAgain}>{t('harness.again')}</Button>}
      <Button component="a" href={withWorkspaceUrl(`/api/harness/${run.id}?download=1`, workspace)}>{t('harness.export')}</Button>
      <Button color="error" disabled={busy} onClick={onDelete}>{t('harness.delete')}</Button>
    </Stack>
    {inUse && <Typography variant="body2">{t('harness.used.help')}</Typography>}
    {better && <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
      {[{ id: 'baseline', prompt: run.input.basePrompt }, better].map(version => <Box key={version.id} sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="subtitle2">{versionName(version.id)}</Typography>
        <Box component="pre" sx={{ ...text, font: 'inherit', bgcolor: 'action.hover', borderRadius: 1, p: 2, m: 0 }}>{version.prompt}</Box>
      </Box>)}
    </Stack>}
    <Typography variant="h6" component="h3">{t('harness.examples')}</Typography>
    {run.examples.map(example => <ExampleRow key={example.id} run={run} example={example} workspace={workspace} />)}
    {run.candidates.length > 1 && <Box component="details">
      <Box component="summary" sx={{ cursor: 'pointer' }}>{t('harness.tries')}</Box>
      {run.candidates.slice(1).map(candidate => <Box key={candidate.id} sx={{ my: 2 }}>
        <Typography variant="subtitle2">{versionName(candidate.id)} · {percent(Math.min(candidate.quality, candidate.compliance))}</Typography>
        <Typography variant="body2" sx={text}>{candidate.rationale}</Typography>
        <Box component="pre" sx={{ ...text, font: 'inherit', bgcolor: 'action.hover', borderRadius: 1, p: 2 }}>{candidate.prompt}</Box>
      </Box>)}
    </Box>}
    {run.lesson && <Alert severity="info"><Typography variant="subtitle2">{t('harness.lessons')}</Typography>{run.lesson}</Alert>}
  </Stack>;
}
