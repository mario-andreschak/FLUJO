'use client';

import { useEffect, useState } from 'react';
import { MenuItem, Stack } from '@mui/material';
import { ForOneself } from '@/frontend/access/LookOnly';
import ImproveAgents from '@/frontend/components/HarnessLab';
import Spinner from '@/frontend/components/shared/Spinner';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useAgentEditor } from '../steps/editor';
import { stepName } from '../steps/stepWords';

/** Tests of this agent, and improving by itself. */
export default function ImproveTab({ shown }: { shown?: string }) {
  const { t } = useI18n();
  const { agent, save } = useAgentEditor();
  const steps = agent.nodes.filter(({ data }) => data.type === 'process');
  const [chosen, setChosen] = useState(shown);
  const [isSaved, setSaved] = useState(false);
  const step = steps.find(({ id }) => id === chosen) ?? steps[0];

  // The tests read the saved agent.
  useEffect(() => { void save().then(() => setSaved(true)); }, [save]);

  if (!step) return t('agentEdit.improve.noAi');
  return (
    <Stack spacing={2} sx={{ maxWidth: 860 }}>
      {steps.length > 1 && (
        <ForOneself>
          <Field select label={t('agentEdit.improve.step')} value={step.id} onChange={event => setChosen(event.target.value)}>
            {steps.map(item => <MenuItem key={item.id} value={item.id}>{stepName(item, t, undefined)}</MenuItem>)}
          </Field>
        </ForOneself>
      )}
      {isSaved ? <ImproveAgents key={step.id} flowId={agent.id} nodeId={step.id} /> : <Spinner />}
    </Stack>
  );
}
