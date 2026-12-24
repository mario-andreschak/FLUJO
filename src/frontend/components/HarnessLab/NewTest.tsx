'use client';

import { useRef, useState } from 'react';
import { Alert, Autocomplete, Box, Button, FormControlLabel, MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import AdvancedSection from '@/frontend/components/shared/AdvancedSection';
import { HARNESS_PROBLEMS, HarnessInputSchema, harnessRequestCount, harnessUnprovenShare, type HarnessInput, type HarnessInputDraft } from '@/shared/types/harness';
import { DEFAULT_HARNESS_RUBRIC } from '@/shared/types/harnessIntegration';
import CaseEditor from './CaseEditor';
import ChatExamples from './ChatExamples';
import { shownRubric, type ModelOption, type TargetOption } from './harnessApi';

export const newDraft = (option: TargetOption | undefined, models: ModelOption[]): HarnessInput => ({
  name: option?.label ?? '', domain: '', modelId: [option?.modelId, models[0]?.id].find(id => models.some(model => model.id === id)) ?? '',
  basePrompt: option?.prompt ?? '', target: option?.target, rubric: option ? DEFAULT_HARNESS_RUBRIC : undefined,
  rounds: 1, reuseLessons: true, cases: [], realTools: [], realReads: true,
});

const cleaned = (draft: HarnessInput): HarnessInputDraft => ({ ...draft, rubric: draft.rubric?.trim() || undefined,
  cases: draft.cases.map(item => ({ ...item, required: item.required.filter(text => text.trim()), forbidden: item.forbidden.filter(text => text.trim()) })) });

/** The first thing that is still missing, or undefined when the test can start. */
function missing(draft: HarnessInput) {
  if (!draft.modelId) return 'harness.need.model' as const;
  if (!draft.name.trim()) return 'harness.need.name' as const;
  if (!draft.cases.length) return 'harness.need.example' as const;
  const parsed = HarnessInputSchema.safeParse(cleaned(draft));
  if (parsed.success) return undefined;
  const known = parsed.error.issues.map(issue => Object.keys(HARNESS_PROBLEMS).find(key => HARNESS_PROBLEMS[key as keyof typeof HARNESS_PROBLEMS] === issue.message));
  const problem = known.find(Boolean) as keyof typeof HARNESS_PROBLEMS | undefined;
  return problem ? `harness.need.${problem}` as const : 'harness.need.input' as const;
}

export default function NewTest({ workspace, option, models, draft, busy, onChange, onStart }: {
  workspace: string; option: TargetOption | undefined; models: ModelOption[]; draft: HarnessInput; busy: boolean;
  onChange: (draft: HarnessInput) => void; onStart: (request: { id: string; input: HarnessInputDraft }) => void;
}) {
  const { t } = useI18n();
  const [asked, setAsked] = useState(false);
  const identity = useRef<{ id: string; payload: string } | undefined>(undefined);
  const set = (change: Partial<HarnessInput>) => onChange({ ...draft, ...change });
  const need = missing(draft);
  const kept = draft.cases.filter(item => item.split === 'holdout').length;
  const tools = [...new Set([...option?.tools ?? [], ...draft.realTools, ...draft.cases.flatMap(item => Object.keys(item.answers ?? {}))])].sort();

  function start() {
    if (need) { setAsked(true); return; }
    const input = cleaned(draft), payload = JSON.stringify(input);
    // A second press after a lost answer finds the same test instead of starting another one.
    if (identity.current?.payload !== payload) identity.current = { id: crypto.randomUUID(), payload };
    onStart({ id: identity.current.id, input });
  }

  return <Stack spacing={3}>
    <Typography variant="h5" component="h2">{t('harness.new')}</Typography>
    {!models.length && <Alert severity="warning">{t('harness.noModels')}</Alert>}
    {!option && <TextField label={t('harness.prompt')} value={draft.basePrompt} disabled={busy} fullWidth multiline minRows={5}
      onChange={event => set({ basePrompt: event.target.value })} />}
    <Box>
      <Typography variant="h6" component="h3">{t('harness.examples')}</Typography>
      <Typography variant="body2" color="text.secondary">{t('harness.examplesHelp')}</Typography>
    </Box>
    {option && <ChatExamples key={option.id} workspace={workspace} target={option.target} cases={draft.cases} disabled={busy} onChange={cases => set({ cases })} />}
    <CaseEditor cases={draft.cases} tools={tools} disabled={busy} onChange={cases => set({ cases })} />
    <TextField label={t('harness.rubric')} helperText={t('harness.rubric.help')} value={shownRubric(draft.rubric, t)} disabled={busy} fullWidth multiline minRows={2}
      onChange={event => set({ rubric: event.target.value })} />
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
      <TextField fullWidth label={t('harness.name')} value={draft.name} disabled={busy} onChange={event => set({ name: event.target.value })} />
      <TextField select fullWidth label={t('harness.model')} value={draft.modelId} disabled={busy || !models.length} onChange={event => set({ modelId: event.target.value })}>
        {models.map(model => <MenuItem value={model.id} key={model.id}>{model.label}</MenuItem>)}
      </TextField>
    </Stack>
    {tools.length > 0 && <Autocomplete multiple disabled={busy} options={tools} value={draft.realTools} getOptionLabel={tool => tool.replace('::', ' · ')}
      onChange={(_, realTools) => set({ realTools })}
      renderInput={params => <TextField {...params} label={t('harness.realTools')} helperText={t('harness.realTools.help')} />} />}
    <AdvancedSection id="improve-agents">
      <Stack spacing={2} sx={{ pt: 1 }}>
        <TextField type="number" label={t('harness.rounds')} helperText={t('harness.rounds.help')} value={draft.rounds} disabled={busy} slotProps={{ htmlInput: { min: 1 } }}
          onChange={event => set({ rounds: Math.max(1, Math.round(Number(event.target.value)) || 1) })} />
        <FormControlLabel label={t('harness.reuse')} control={<Switch checked={draft.reuseLessons} disabled={busy} onChange={event => set({ reuseLessons: event.target.checked })} />} />
        {option && <FormControlLabel label={t('harness.realReads')} control={<Switch checked={draft.realReads} disabled={busy} onChange={event => set({ realReads: event.target.checked })} />} />}
      </Stack>
    </AdvancedSection>
    {draft.cases.length > 0 && <Alert severity="info">
      {t(kept ? 'harness.proof.before' : 'harness.proof.beforeNone', { count: kept, share: kept ? harnessUnprovenShare(kept) : 100 })}
      {' '}{t('harness.requests', { count: harnessRequestCount(draft) })}
    </Alert>}
    {asked && need && <Alert severity="warning">{t(need)}</Alert>}
    <Button variant="contained" size="large" disabled={busy} onClick={start}>{t('harness.run')}</Button>
  </Stack>;
}
