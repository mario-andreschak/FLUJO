'use client';

import { useId, useMemo } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import { DetailsHead, GrowingList, ItemRow, Section, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FactoryObservatorySnapshot } from '@/shared/types/factoryObservatory';
import { clock } from '../page/machineWords';
import type { FactoryTreeState } from './useFactoryTree';

type Cell = FactoryObservatorySnapshot['cells'][number];
const DEEPEST_SHOWN = 6;

/** Each one below the one it works for. */
function treeOrder(cells: readonly Cell[]): Cell[] {
  const below = Map.groupBy(cells, (cell) => cell.parentId);
  const ordered: Cell[] = [];
  const waiting = (below.get(null) ?? []).toReversed();
  for (let cell = waiting.pop(); cell; cell = waiting.pop()) {
    ordered.push(cell);
    waiting.push(...(below.get(cell.id) ?? []).toSorted((a, b) => b.id.localeCompare(a.id)));
  }
  return ordered;
}

/** The team FACTORY runs by itself: who works for whom, and what everyone is there for. It is only looked at here. */
export default function FactoryTree({ tree: { snapshot, isStale } }: { tree: FactoryTreeState }) {
  const { t, tp, formatDate, formatNumber } = useI18n();
  const id = useId();
  const cells = useMemo(() => treeOrder(snapshot?.cells ?? []), [snapshot]);
  if (!snapshot) return <Typography>{t('magicLink.notFound')}</Typography>;
  const { mission, factoryId, status, tasks, observedAt, unresolvedEffects } = snapshot;
  const tasksOf = (cell: Cell) => tasks.filter(({ owner }) => owner === cell.id).length;
  return (
    <Stack component="section" aria-labelledby={id} data-testid="factory-observatory" spacing={2.5}>
      <DetailsHead id={id} name={mission || factoryId} about={['FACTORY', mission && factoryId].filter(Boolean).join(' · ')} />
      <Stack spacing={0.5}>
        <StatusLabel state={status === 'active' ? 'working' : 'paused'} label={t(status === 'active' ? 'fleet.swarm.state.working' : 'fleet.swarm.state.paused')} />
        <Typography variant="body2" color="textSecondary">
          {[t('machines.state.asOf', { time: clock(observedAt, { formatDate }) }), tp('machines.factory.tasks', tasks.length), unresolvedEffects > 0 && t('machines.factory.unsettled', { count: formatNumber(unresolvedEffects) })].filter(Boolean).join(' · ')}
        </Typography>
        {isStale && <Alert severity="warning">{t('ultrateam.fleet.unavailable')} {t('ultrateam.fleet.stale')}</Alert>}
        <Typography variant="body2" color="textSecondary">{t('machines.factory.onlyLook')}</Typography>
      </Stack>
      <Section title={t('ultrateam.members')}>
        <GrowingList items={cells}>
          {(cell) => {
            const count = tasksOf(cell);
            const what = cell.status === 'retired' ? t('ultrateam.fleet.state.retired') : count > 0 && tp('machines.factory.tasks', count);
            return (
              <li key={cell.id}>
                <Box sx={{ ml: Math.min(cell.depth, DEEPEST_SHOWN) * 2 - 1 }}>
                  <ItemRow
                    primary={cell.id}
                    secondary={[cell.role, cell.purpose].filter(Boolean).join(' · ')}
                    state={what && <Typography component="span" variant="body2" color="textSecondary">{what}</Typography>}
                  />
                </Box>
              </li>
            );
          }}
        </GrowingList>
      </Section>
    </Stack>
  );
}
