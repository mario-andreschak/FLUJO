'use client';

import { useState } from 'react';
import { Box, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import ForumOutlined from '@mui/icons-material/ForumOutlined';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { harnessSplitAt, normalizeHarnessTask, withHarnessLearning, type HarnessCase, type HarnessExample, type HarnessExamplePage } from '@/shared/types/harness';
import type { HarnessTarget } from '@/shared/types/harnessIntegration';
import { harnessRequest, problemOf, toolName, type Problem } from './harnessApi';
import ProblemNote from './ProblemNote';

/** How many of the newest requests are chosen when nobody has chosen any. */
const FIRST_CHOICE = 4;

export default function ChatExamples({ workspace, target, cases, disabled, onChange }: {
  workspace: string; target: HarnessTarget; cases: HarnessCase[]; disabled: boolean; onChange: (cases: HarnessCase[]) => void;
}) {
  const { t, formatDay } = useI18n();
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

  return (
    <Stack spacing={1}>
      {!found && <QuietButton disabled={disabled} loading={loading} startIcon={<ForumOutlined />} onClick={() => void load()} sx={{ alignSelf: 'flex-start', ml: -1.5 }}>{t('harness.fromChats')}</QuietButton>}
      {problem && <ProblemNote problem={problem} />}
      {found && (
        <Box component="fieldset" sx={{ border: 1, borderColor: 'divider', borderRadius: 1.25, px: 2, py: 1, m: 0, minWidth: 0 }}>
          <Typography component="legend" sx={{ fontWeight: 570 }}>{t('harness.fromChats.title')}</Typography>
          {!found.length && <Typography color="textSecondary">{t('harness.fromChats.none')}</Typography>}
          <Box sx={{ maxHeight: 320, overflowY: 'auto' }}>
            {found.map(example => (
              <FormControlLabel
                key={example.from.messageId}
                sx={{ display: 'flex', alignItems: 'flex-start', mr: 0 }}
                disabled={disabled}
                control={(
                  <Checkbox
                    size="small"
                    checked={chosen(example)}
                    onChange={event => {
                      if (event.target.checked) add([example]);
                      else onChange(withHarnessLearning(cases.filter(item => normalizeHarnessTask(item.input) !== normalizeHarnessTask(example.input))));
                    }}
                  />
                )}
                label={(
                  <Box sx={{ py: 0.75, minWidth: 0 }}>
                    <CutText lines={3} component="div" sx={{ overflowWrap: 'anywhere' }}>{example.input}</CutText>
                    <Typography variant="body2" color="textSecondary">{[example.chat, formatDay(example.at), ...example.tools.map(toolName)].filter(Boolean).join(' · ')}</Typography>
                  </Box>
                )}
              />
            ))}
          </Box>
          {next && <QuietButton size="small" disabled={disabled} loading={loading} onClick={() => void load(next)}>{t('harness.showOlder')}</QuietButton>}
        </Box>
      )}
    </Stack>
  );
}
