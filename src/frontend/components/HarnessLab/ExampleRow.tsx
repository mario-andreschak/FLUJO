'use client';

import { useEffect, useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { CutText, Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { HarnessExampleEvidence, HarnessRunView } from '@/shared/types/harness';
import { harnessRequest, problemOf, toolName, type Problem } from './harnessApi';
import ProblemNote from './ProblemNote';
import { percent, useVersionName } from './runWords';
import WrittenText from './WrittenText';

type Probe = HarnessExampleEvidence['probes'][number];

function Answer({ probe, versionName }: { probe: Probe; versionName: string }) {
  const { t } = useI18n();
  const small = { variant: 'body2', sx: { overflowWrap: 'anywhere' } } as const;
  return (
    <Box>
      <Typography sx={{ fontWeight: 570 }}>{versionName} · {percent(Math.min(probe.quality, probe.compliance))}</Typography>
      <WrittenText>{probe.output}</WrittenText>
      {probe.missing.length > 0 && <Typography {...small}>{t('harness.missing')}: {probe.missing.join(' · ')}</Typography>}
      {probe.violations.length > 0 && <Typography {...small}>{t('harness.violations')}: {probe.violations.join(' · ')}</Typography>}
      {probe.evaluatorReason && <Typography {...small}>{t('harness.judgement')}: {probe.evaluatorReason}</Typography>}
      {probe.toolTrace?.map((call, index) => (
        <Typography {...small} color="textSecondary" key={index}>
          {toolName(call.name)}: {t(call.answeredBy ? `harness.answeredBy.${call.answeredBy}` : call.matched ? 'harness.answeredBy.recorded' : 'harness.answeredBy.nobody')}
        </Typography>
      ))}
      {probe.answeredBy && <Typography {...small} color="textSecondary">{t('harness.answered', { names: probe.answeredBy.join(', ') })}</Typography>}
      <Fold title={t('harness.details')}>
        <Typography variant="body2">{(probe.durationMs / 1000).toFixed(1)} s · {t('harness.tokenCount', { count: probe.tokens ?? '—' })}</Typography>
        {probe.systemPrompts?.map((prompt, index) => <WrittenText key={index}>{`${prompt.nodeId}\n${prompt.text}`}</WrittenText>)}
      </Fold>
    </Box>
  );
}

type RowProps = { run: HarnessRunView; example: HarnessRunView['examples'][number]; workspace: string };

/** The answers are read when a person looks at the example. */
function Answers({ run, example, workspace }: RowProps) {
  const versionName = useVersionName(run);
  const [evidence, setEvidence] = useState<HarnessExampleEvidence>();
  const [problem, setProblem] = useState<Problem>();
  useEffect(() => {
    const controller = new AbortController();
    harnessRequest<HarnessExampleEvidence>(workspace, `/${run.id}?${new URLSearchParams({ example: example.id })}`, { signal: controller.signal })
      .then(setEvidence, cause => { if (!controller.signal.aborted) setProblem(problemOf(cause)); });
    return () => controller.abort();
  }, [workspace, run.id, example.id]);
  if (problem) return <ProblemNote problem={problem} />;
  if (!evidence) return <Spinner />;
  return (
    <Stack spacing={2}>
      <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{evidence.case.input}</Typography>
      {evidence.probes.map(probe => <Answer key={probe.candidateId} probe={probe} versionName={versionName(probe.candidateId)} />)}
    </Stack>
  );
}

export default function ExampleRow({ run, example, workspace }: RowProps) {
  const { t } = useI18n();
  const untestable = run.untestable?.[example.id];
  const stoppedOn = run.stoppedOn?.[example.id];
  const facts = [
    t(example.split === 'train' ? 'harness.train' : 'harness.holdout'),
    untestable && t('harness.untestable', { tool: toolName(untestable) }),
    stoppedOn !== undefined && t('harness.stoppedOn'),
    example.before !== undefined && `${t('harness.now')}: ${percent(example.before)}`,
    example.after !== undefined && `${t('harness.better')}: ${percent(example.after)}`,
  ].filter(Boolean).join(' · ');
  return (
    <Fold title={(
      <Box component="span" sx={{ minWidth: 0 }}>
        <CutText lines={2} component="span" sx={{ color: 'text.primary', overflowWrap: 'anywhere' }}>{example.input}</CutText>
        <Typography component="span" variant="body2" color="textSecondary">{facts}</Typography>
      </Box>
    )}>
      <Box sx={{ pl: 3 }}>
        {stoppedOn && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{stoppedOn}</Typography>}
        <Answers run={run} example={example} workspace={workspace} />
      </Box>
    </Fold>
  );
}
