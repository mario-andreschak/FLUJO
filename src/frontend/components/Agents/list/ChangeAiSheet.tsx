'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { MainButton, PickField, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AgentRow } from '@/shared/types/agents';
import type { Model } from '@/shared/types/model';
import { compareNames } from '@/utils/shared/compareNames';
import { changeAis, NO_AI, type ChangedAgent } from '../steps/changeAis';

const AS_IT_IS = '';
const ALL = 'all-of-them';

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
  const names = models.map(model => ({ id: model.id, name: nameOfModel(model) })).toSorted((left, right) => compareNames(left.name, right.name));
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
          <PickField
            key={id}
            label={name}
            help={tp('agents.changeAi.in', count)}
            value={(id === ALL ? forAll : instead[id]) ?? AS_IT_IS}
            options={[{ id: AS_IT_IS, name: t('agents.changeAi.stays') }, ...names.filter(model => id === ALL || model.id !== id || model.id === instead[id])]}
            onPick={picked => setInstead(current => ({ ...current, ...Object.fromEntries((id === ALL ? used.map(one => one.id) : [id]).map(one => [one, picked])) }))}
          />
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
