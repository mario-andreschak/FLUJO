'use client';

import { useRef, useState } from 'react';
import { Alert, Autocomplete, Box, MenuItem, Stack, Typography } from '@mui/material';
import { NumberValue, Toggle } from '@/frontend/components/Agents/steps/forms/parts';
import { Field, Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { HARNESS_PROBLEMS, HarnessInputSchema, harnessRequestCount, type HarnessInput, type HarnessInputDraft } from '@/shared/types/harness';
import { DEFAULT_HARNESS_RUBRIC } from '@/shared/types/harnessIntegration';
import CaseEditor from './CaseEditor';
import ChatExamples from './ChatExamples';
import { shownRubric, toolName, type ModelOption, type TargetOption } from './harnessApi';
import { useToolsOfApps } from './useToolsOfApps';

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

export default function NewTest({ workspace, option, models, draft, busy, onChange, onStart, onStartOver, onBringBack }: {
  workspace: string; option: TargetOption | undefined; models: ModelOption[]; draft: HarnessInput; busy: boolean;
  onChange: (draft: HarnessInput) => void; onStart: (request: { id: string; input: HarnessInputDraft }) => void;
  onStartOver?: () => void; onBringBack?: () => void;
}) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const [asked, setAsked] = useState(false);
  const identity = useRef<{ id: string; payload: string } | undefined>(undefined);
  const set = (change: Partial<HarnessInput>) => onChange({ ...draft, ...change });
  const need = missing(draft);
  const kept = draft.cases.filter(item => item.split === 'holdout').length;
  const toolsOfApps = useToolsOfApps(option?.apps);
  const tools = [...new Set([...option?.tools ?? [], ...toolsOfApps, ...draft.realTools, ...draft.cases.flatMap(item => Object.keys(item.answers ?? {}))])].sort();

  function start() {
    if (need) { setAsked(true); return; }
    const input = cleaned(draft), payload = JSON.stringify(input);
    // A second press after a lost answer finds the same test instead of starting another one.
    if (identity.current?.payload !== payload) identity.current = { id: crypto.randomUUID(), payload };
    onStart({ id: identity.current.id, input });
  }

  return (
    <Stack spacing={3}>
      {!models.length && <Alert severity="warning">{t('harness.noModels')}</Alert>}
      {!option && <Field label={t('harness.prompt')} value={draft.basePrompt} disabled={busy} multiline minRows={5} onChange={event => set({ basePrompt: event.target.value })} />}
      <Box role="group" aria-label={t('harness.examples')}>
        <Typography component="h3" variant="h3">{t('harness.examples')}</Typography>
        <Typography color="textSecondary" sx={{ mb: 1 }}>{t('harness.examplesHelp')}</Typography>
        {option && <ChatExamples key={option.id} workspace={workspace} target={option.target} cases={draft.cases} disabled={busy} onChange={cases => set({ cases })} />}
        <CaseEditor cases={draft.cases} tools={tools} disabled={busy} onChange={cases => set({ cases })} />
      </Box>
      <Field label={t('harness.rubric')} help={t('harness.rubric.help')} value={shownRubric(draft.rubric, t)} disabled={busy} multiline minRows={2} onChange={event => set({ rubric: event.target.value })} />
      <Field select label={t('harness.model')} value={draft.modelId} disabled={busy || !models.length} onChange={event => set({ modelId: event.target.value })}>
        {models.map(model => <MenuItem value={model.id} key={model.id}>{model.label}</MenuItem>)}
      </Field>
      <Fold title={t('harness.more')}>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          <Field label={t('harness.name')} value={draft.name} disabled={busy} onChange={event => set({ name: event.target.value })} />
          <NumberValue label={t('harness.rounds')} help={t('harness.rounds.help')} wrong={t('agentEdit.wholeNumber')} isRequired value={draft.rounds} onChange={rounds => set({ rounds: rounds ?? 1 })} />
          {tools.length > 0 && (
            <Autocomplete
              multiple
              disabled={busy || isLookOnly}
              options={tools}
              value={draft.realTools}
              getOptionLabel={toolName}
              onChange={(_, realTools) => set({ realTools })}
              renderInput={({ size: _size, ...params }) => <Field {...params} label={t('harness.realTools')} help={t('harness.realTools.help')} />}
            />
          )}
          <div>
            {option && <Toggle label={t('harness.realReads')} checked={draft.realReads} onChange={realReads => set({ realReads })} />}
            <Toggle label={t('harness.reuse')} checked={draft.reuseLessons} onChange={reuseLessons => set({ reuseLessons })} />
          </div>
        </Stack>
      </Fold>
      {draft.cases.length > 0 && (
        <Typography color="textSecondary">
          {t(kept ? 'harness.proof.before' : 'harness.proof.beforeNone', { count: kept })}
          {' '}{t('harness.requests', { count: harnessRequestCount(draft) })}
        </Typography>
      )}
      <div>
        {asked && need && <Typography role="alert" color="error" sx={{ mb: 1 }}>{t(need)}</Typography>}
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
          <MainButton disabled={busy} onClick={start}>{t('harness.run')}</MainButton>
          {onStartOver && <QuietButton changes disabled={busy} onClick={onStartOver}>{t('harness.startOver')}</QuietButton>}
          {onBringBack && <QuietButton changes disabled={busy} onClick={onBringBack}>{t('harness.bringBack')}</QuietButton>}
        </Stack>
      </div>
    </Stack>
  );
}
