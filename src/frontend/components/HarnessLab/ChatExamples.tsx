'use client';

import { useState } from 'react';
import { Box, Button, Checkbox, CircularProgress, FormControlLabel, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { harnessSplitAt, normalizeHarnessTask, withHarnessLearning, type HarnessCase, type HarnessExample, type HarnessExamplePage } from '@/shared/types/harness';
import type { HarnessTarget } from '@/shared/types/harnessIntegration';
import { harnessRequest, problemOf, type Problem } from './harnessApi';
import ProblemNote from './ProblemNote';

/** How many of the newest requests are chosen when nobody has chosen any. */
const FIRST_CHOICE = 4;

export default function ChatExamples({ workspace, target, cases, disabled, onChange }: {
  workspace: string; target: HarnessTarget; cases: HarnessCase[]; disabled: boolean; onChange: (cases: HarnessCase[]) => void;
}) {
  const { t, formatDate } = useI18n();
  const [found, setFound] = useState<HarnessExample[]>();
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const chosen = (example: HarnessExample) => cases.some(item => normalizeHarnessTask(item.input) === normalizeHarnessTask(example.input));
  const add = (examples: HarnessExample[]) => {
    const list = cases.filter(item => item.input.trim());
    for (const { from, input } of examples) {
      if (list.some(item => normalizeHarnessTask(item.input) === normalizeHarnessTask(input))) continue;
      list.push({ id: crypto.randomUUID(), split: harnessSplitAt(list.length), input, required: [], forbidden: [], from });
    }
    onChange(list);
  };

  async function load(cursor?: string) {
    const { kind, nodeId: _nodeId, ...owner } = target;
    void kind; void _nodeId;
    setLoading(true); setProblem(undefined);
    try {
      const page = await harnessRequest<HarnessExamplePage>(workspace, `/examples?${new URLSearchParams({ ...owner, ...(cursor ? { cursor } : {}) })}`);
      setFound([...(cursor ? found ?? [] : []), ...page.examples]);
      setNext(page.next);
      if (!cursor && !cases.some(item => item.input.trim())) add(page.examples.slice(0, FIRST_CHOICE));
    } catch (cause) { setProblem(problemOf(cause)); }
    finally { setLoading(false); }
  }

  return <Stack spacing={1}>
    {!found && <Button variant="contained" disabled={disabled || loading} onClick={() => void load()} sx={{ alignSelf: 'flex-start' }}
      startIcon={loading ? <CircularProgress size={16} /> : undefined}>{t('harness.fromChats')}</Button>}
    {problem && <ProblemNote problem={problem} />}
    {found && <Box component="fieldset" sx={{ border: 1, borderColor: 'divider', borderRadius: 2, px: 2, py: 1, m: 0, minWidth: 0 }}>
      <Typography component="legend" variant="subtitle2">{t('harness.fromChats.title')}</Typography>
      {!found.length && <Typography variant="body2">{t('harness.fromChats.none')}</Typography>}
      <Box sx={{ maxHeight: 320, overflowY: 'auto' }}>
        {found.map(example => <FormControlLabel key={example.from.messageId} sx={{ display: 'flex', alignItems: 'flex-start', mr: 0 }} disabled={disabled}
          control={<Checkbox size="small" checked={chosen(example)} onChange={event => {
            if (event.target.checked) add([example]);
            else onChange(withHarnessLearning(cases.filter(item => normalizeHarnessTask(item.input) !== normalizeHarnessTask(example.input))));
          }} />}
          label={<Box sx={{ py: 0.75, minWidth: 0 }}>
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{example.input.length > 200 ? `${example.input.slice(0, 200)}…` : example.input}</Typography>
            <Typography variant="caption" color="text.secondary">{[example.chat, formatDate(example.at), ...example.tools.map(tool => tool.replace('::', ' · '))].filter(Boolean).join(' – ')}</Typography>
          </Box>} />)}
      </Box>
      {next && <Button size="small" disabled={disabled || loading} onClick={() => void load(next)}>{t('harness.showOlder')}</Button>}
    </Box>}
  </Stack>;
}
