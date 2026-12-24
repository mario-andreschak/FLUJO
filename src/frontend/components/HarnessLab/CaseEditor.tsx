'use client';

import { Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { harnessSplitAt, withHarnessLearning, type HarnessCase } from '@/shared/types/harness';
import { useI18n } from '@/frontend/contexts/I18nContext';

const answerText = (answer: NonNullable<HarnessCase['answers']>[string]) => typeof answer === 'string' ? answer : JSON.stringify(answer, null, 2);

function ToolAnswers({ example, tools, disabled, onChange }: {
  example: HarnessCase; tools: string[]; disabled: boolean; onChange: (answers: HarnessCase['answers']) => void;
}) {
  const { t } = useI18n();
  const answers = Object.entries(example.answers ?? {});
  const free = tools.filter(tool => !example.answers?.[tool] && example.answers?.[tool] !== '');
  const write = (entries: typeof answers) => onChange(entries.length ? Object.fromEntries(entries) : undefined);
  return <>
    {answers.map(([tool, answer], index) => <Stack key={tool} direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
      <TextField fullWidth multiline label={t('harness.answerOf', { tool: tool.replace('::', ' · ') })} value={answerText(answer)} disabled={disabled}
        onChange={event => write(answers.map((entry, i) => i === index ? [tool, event.target.value] : entry))} />
      <Button disabled={disabled} onClick={() => write(answers.filter((_, i) => i !== index))}>{t('harness.remove')}</Button>
    </Stack>)}
    {free.length > 0 && <TextField select size="small" label={t('harness.addAnswer')} value="" disabled={disabled} helperText={t('harness.addAnswer.help')}
      onChange={event => write([...answers, [event.target.value, '']])}>
      {free.map(tool => <MenuItem key={tool} value={tool}>{tool.replace('::', ' · ')}</MenuItem>)}
    </TextField>}
  </>;
}

export default function CaseEditor({ cases, tools = [], disabled, onChange }: {
  cases: HarnessCase[]; tools?: string[]; disabled: boolean; onChange: (cases: HarnessCase[]) => void;
}) {
  const { t } = useI18n();
  const update = (index: number, change: Partial<HarnessCase>) => onChange(cases.map((item, i) => i === index ? { ...item, ...change } : item));
  return <Stack spacing={2}>
    {cases.map((example, index) => <Box key={example.id} sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 2 }}>
      <Stack spacing={2}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
          <Typography sx={{ flex: 1 }}>{t('harness.example', { number: index + 1 })}</Typography>
          <TextField select label={t('harness.set')} value={example.split} size="small" disabled={disabled}
            onChange={event => update(index, { split: event.target.value as HarnessCase['split'] })}>
            <MenuItem value="train">{t('harness.train')}</MenuItem><MenuItem value="holdout">{t('harness.holdout')}</MenuItem>
          </TextField>
          <Button disabled={disabled} onClick={() => onChange(withHarnessLearning(cases.filter((_, i) => i !== index)))}>{t('harness.remove')}</Button>
        </Stack>
        <TextField fullWidth multiline minRows={2} maxRows={10} label={t('harness.input')} value={example.input} disabled={disabled}
          helperText={example.from && t('harness.fromChat')} onChange={event => update(index, { input: event.target.value, from: undefined })} />
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
          <TextField fullWidth multiline label={t('harness.required')} value={example.required.join('\n')} disabled={disabled}
            onChange={event => update(index, { required: event.target.value.split('\n') })} />
          <TextField fullWidth multiline label={t('harness.forbidden')} value={example.forbidden.join('\n')} disabled={disabled}
            onChange={event => update(index, { forbidden: event.target.value.split('\n') })} />
        </Stack>
        <ToolAnswers example={example} tools={tools} disabled={disabled} onChange={answers => update(index, { answers })} />
      </Stack>
    </Box>)}
    <Button disabled={disabled} sx={{ alignSelf: 'flex-start' }} onClick={() => onChange([...cases, {
      id: crypto.randomUUID(), split: harnessSplitAt(cases.length), input: '', required: [], forbidden: [],
    }])}>{t('harness.addExample')}</Button>
  </Stack>;
}
