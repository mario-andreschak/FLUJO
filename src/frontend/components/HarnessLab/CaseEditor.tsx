'use client';

import { Box, MenuItem, Stack, Typography } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { harnessSplitAt, withHarnessLearning, type HarnessCase } from '@/shared/types/harness';
import { toolName } from './harnessApi';

const answerText = (answer: NonNullable<HarnessCase['answers']>[string]) => typeof answer === 'string' ? answer : JSON.stringify(answer, null, 2);

function ToolAnswers({ example, tools, disabled, onChange }: {
  example: HarnessCase; tools: string[]; disabled: boolean; onChange: (answers: HarnessCase['answers']) => void;
}) {
  const { t } = useI18n();
  const answers = Object.entries(example.answers ?? {});
  const free = tools.filter(tool => example.answers?.[tool] === undefined);
  const write = (entries: typeof answers) => onChange(entries.length ? Object.fromEntries(entries) : undefined);
  return (
    <>
      {answers.map(([tool, answer], index) => (
        <Box key={tool}>
          <Field multiline label={t('harness.answerOf', { tool: toolName(tool) })} value={answerText(answer)} disabled={disabled}
            onChange={event => write(answers.map((entry, i) => i === index ? [tool, event.target.value] : entry))} />
          <QuietButton size="small" disabled={disabled} onClick={() => write(answers.filter((_, i) => i !== index))}>{t('harness.remove')}</QuietButton>
        </Box>
      ))}
      {free.length > 0 && (
        <Field select label={t('harness.addAnswer')} value="" disabled={disabled} help={t('harness.addAnswer.help')} onChange={event => write([...answers, [event.target.value, '']])}>
          {free.map(tool => <MenuItem key={tool} value={tool}>{toolName(tool)}</MenuItem>)}
        </Field>
      )}
    </>
  );
}

export default function CaseEditor({ cases, tools = [], disabled, onChange }: {
  cases: HarnessCase[]; tools?: string[]; disabled: boolean; onChange: (cases: HarnessCase[]) => void;
}) {
  const { t } = useI18n();
  const update = (index: number, change: Partial<HarnessCase>) => onChange(cases.map((item, i) => i === index ? { ...item, ...change } : item));
  return (
    <Stack spacing={2}>
      {cases.map((example, index) => (
        <Stack key={example.id} role="group" aria-label={t('harness.example', { number: index + 1 })} spacing={2} sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 1.25 }}>
          <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
            <Typography sx={{ fontWeight: 570 }}>{t('harness.example', { number: index + 1 })}</Typography>
            <QuietButton size="small" disabled={disabled} onClick={() => onChange(withHarnessLearning(cases.filter((_, i) => i !== index)))}>{t('harness.remove')}</QuietButton>
          </Stack>
          <Field multiline minRows={2} maxRows={10} label={t('harness.input')} value={example.input} disabled={disabled}
            help={example.from && t('harness.fromChat')} onChange={event => update(index, { input: event.target.value, from: undefined })} />
          <Field select label={t('harness.set')} value={example.split} disabled={disabled} onChange={event => update(index, { split: event.target.value as HarnessCase['split'] })}>
            <MenuItem value="train">{t('harness.train')}</MenuItem>
            <MenuItem value="holdout">{t('harness.holdout')}</MenuItem>
          </Field>
          <Field multiline label={t('harness.required')} value={example.required.join('\n')} disabled={disabled} onChange={event => update(index, { required: event.target.value.split('\n') })} />
          <Field multiline label={t('harness.forbidden')} value={example.forbidden.join('\n')} disabled={disabled} onChange={event => update(index, { forbidden: event.target.value.split('\n') })} />
          <ToolAnswers example={example} tools={tools} disabled={disabled} onChange={answers => update(index, { answers })} />
        </Stack>
      ))}
      <QuietButton disabled={disabled} startIcon={<AddRounded />} sx={{ alignSelf: 'flex-start', ml: -1.5 }} onClick={() => onChange([...cases, {
        id: crypto.randomUUID(), split: harnessSplitAt(cases.length), input: '', required: [], forbidden: [],
      }])}>{t('harness.addExample')}</QuietButton>
    </Stack>
  );
}
