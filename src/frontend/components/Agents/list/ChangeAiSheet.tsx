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
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { standInModel } from '@/utils/shared/flowModelReplacement';
import { changeStep, withAi } from '../steps/stepEdits';

const AS_IT_IS = '';
const NO_AI = '';
const ALL = 'all-of-them';

export interface ChangedAgent {
  before: Flow;
  after: Flow;
}

/** The AI that does a step now. A step whose AI is gone counts to the one that stands in for it, as in the list. */
function aiNow({ type, properties }: FlowNode['data'], models: readonly Model[], standIn?: Model): string | undefined {
  if (type !== 'process') return undefined;
  const bound = properties?.boundModel;
  if (typeof bound !== 'string' || !bound) return NO_AI;
  return models.some(({ id }) => id === bound) ? bound : standIn?.id ?? NO_AI;
}

/** Gives the steps of all agents another AI. Steps with an AI that was not chosen stay as they are. */
async function changeAis(ids: readonly string[], models: readonly Model[], instead: ReadonlyMap<string, Model>, onEach: (changed: ChangedAgent) => void): Promise<void> {
  for (const id of ids) {
    const before = await flowService.readFlow(id);
    if (!before) continue;
    const standIn = standInModel(models, before.allowedModels);
    const mine = before.nodes.reduce((agent, node) => {
      const now = aiNow(node.data, models, standIn);
      const model = now === undefined ? undefined : instead.get(now);
      return model ? changeStep(agent, node.id, data => withAi(data, model, models.find(item => item.id === now))) : agent;
    }, before);
    if (mine !== before) onEach({ before, after: await flowService.saveChanges(before, mine) });
  }
}

/** Another AI for all chosen agents, one choice for each AI they use now. */
export default function ChangeAiSheet({ agents, models, onClose, onChanged }: {
  agents: readonly AgentRow[];
  models: readonly Model[];
  onClose: () => void;
  /** Also when it did not work for all of them. */
  onChanged: (changed: ChangedAgent[]) => void;
}) {
  const { t, tp } = useI18n();
  const [instead, setInstead] = useState<Record<string, string>>({});
  const doing = useDoing();
  const withoutAi = agents.filter(({ needsAi }) => needsAi).length;
  const used = [
    ...(withoutAi ? [{ id: NO_AI, name: t('agents.changeAi.without'), count: withoutAi }] : []),
    ...[...new Set(agents.flatMap(row => row.models))].map(id => ({
      id,
      name: nameOfModel(models.find(model => model.id === id) ?? { name: id }),
      count: agents.filter(row => row.models.includes(id)).length,
    })),
  ];
  const names = models.map(model => ({ id: model.id, name: nameOfModel(model) })).toSorted((left, right) => left.name.localeCompare(right.name));
  const forAll = used.every(({ id }) => instead[id] === instead[used[0].id]) ? instead[used[0]?.id] : undefined;
  const chosen = new Map(Object.entries(instead).flatMap(([id, other]) => {
    const model = other === id ? undefined : models.find(item => item.id === other);
    return model ? [[id, model] as const] : [];
  }));

  return (
    <Sheet open title={t('agents.changeAi')} onClose={onClose}>
      <Stack component="form" spacing={2.5} onSubmit={event => {
        event.preventDefault();
        const changed: ChangedAgent[] = [];
        void doing.run(() => changeAis(agents.map(({ id }) => id), models, chosen, one => changed.push(one)).finally(() => onChanged(changed)), onClose);
      }}>
        {used.length === 0 && <Typography>{t('agents.changeAi.none')}</Typography>}
        {[...(used.length > 1 ? [{ id: ALL, name: t('agents.changeAi.all'), count: agents.length }] : []), ...used].map(({ id, name, count }) => (
          <Field
            key={id}
            select
            label={name}
            help={tp('agents.changeAi.in', count)}
            value={(id === ALL ? forAll : instead[id]) ?? AS_IT_IS}
            onChange={event => setInstead(current => ({ ...current, ...Object.fromEntries((id === ALL ? used.map(one => one.id) : [id]).map(one => [one, event.target.value])) }))}
            slotProps={{ select: { displayEmpty: true } }}
          >
            <MenuItem value={AS_IT_IS}>{t('agents.changeAi.stays')}</MenuItem>
            {names.filter(model => id === ALL || model.id !== id || model.id === instead[id]).map(model => <MenuItem key={model.id} value={model.id}>{model.name}</MenuItem>)}
          </Field>
        ))}
        <Failed reason={doing.failed}>{t('agents.changeAi.failed')}</Failed>
        <Stack direction="row" spacing={1}>
          <MainButton type="submit" loading={doing.isBusy} disabled={chosen.size === 0}>{t('agents.changeAi.do')}</MainButton>
          <QuietButton onClick={onClose}>{t('common.cancel')}</QuietButton>
        </Stack>
      </Stack>
    </Sheet>
  );
}
