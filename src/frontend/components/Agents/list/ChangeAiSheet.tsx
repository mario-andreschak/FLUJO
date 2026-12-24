'use client';

import { useState } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { Field, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import type { AgentRow } from '@/shared/types/agents';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { remapFlowModelBindings, type FlowModelReplacementMap } from '@/utils/shared/flowModelReplacement';

const AS_IT_IS = '';

export interface ChangedAgent {
  before: Flow;
  after: Flow;
}

/** Gives the steps of all agents another AI. Steps with an AI that was not chosen stay as they are. */
async function changeAis(ids: readonly string[], instead: FlowModelReplacementMap): Promise<ChangedAgent[]> {
  const changed: ChangedAgent[] = [];
  for (const id of ids) {
    const before = await flowService.readFlow(id);
    const { flow, replacedNodeCount } = before ? remapFlowModelBindings(before, instead) : { flow: null, replacedNodeCount: 0 };
    if (before && flow && replacedNodeCount) changed.push({ before, after: await flowService.saveChanges(before, flow) });
  }
  return changed;
}

/** Another AI for all chosen agents, one choice for each AI they use now. */
export default function ChangeAiSheet({ agents, models, onClose, onChanged }: {
  agents: readonly AgentRow[];
  models: readonly Model[];
  onClose: () => void;
  onChanged: (changed: ChangedAgent[]) => void;
}) {
  const { t, tp } = useI18n();
  const [instead, setInstead] = useState<Record<string, string>>({});
  const doing = useDoing();
  const used = [...new Set(agents.flatMap(row => row.models))].map(id => ({
    id,
    name: nameOfModel(models.find(model => model.id === id) ?? { name: id }),
    count: agents.filter(row => row.models.includes(id)).length,
  }));
  const chosen = Object.entries(instead).flatMap(([id, other]) => {
    const model = other === id ? undefined : models.find(item => item.id === other);
    return model ? [[id, { id: model.id, name: model.name }] as const] : [];
  });

  return (
    <Sheet open title={t('agents.changeAi')} onClose={onClose}>
      <Stack component="form" spacing={2.5} onSubmit={event => {
        event.preventDefault();
        void doing.run(() => changeAis(agents.map(({ id }) => id), Object.fromEntries(chosen)), onChanged);
      }}>
        {used.length === 0 && <Typography>{t('agents.changeAi.none')}</Typography>}
        {used.map(({ id, name, count }) => (
          <Field
            key={id}
            select
            label={name}
            help={tp('agents.changeAi.in', count)}
            value={instead[id] ?? AS_IT_IS}
            onChange={event => setInstead(current => ({ ...current, [id]: event.target.value }))}
            slotProps={{ select: { displayEmpty: true } }}
          >
            <MenuItem value={AS_IT_IS}>{t('agents.changeAi.stays')}</MenuItem>
            {models.filter(model => model.id !== id).map(model => <MenuItem key={model.id} value={model.id}>{nameOfModel(model)}</MenuItem>)}
          </Field>
        ))}
        <Failed reason={doing.failed}>{t('agents.changeAi.failed')}</Failed>
        <Stack direction="row" spacing={1}>
          <MainButton type="submit" loading={doing.isBusy} disabled={chosen.length === 0}>{t('agents.changeAi.do')}</MainButton>
          <QuietButton onClick={onClose}>{t('common.cancel')}</QuietButton>
        </Stack>
      </Stack>
    </Sheet>
  );
}
