'use client';

import { useMemo, useState } from 'react';
import { Alert, MenuItem } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { EmptyState, Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { lazyEssential } from '@/frontend/lazy';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { Pause } from '../page/NextStart';
import type { PageNames } from '../page/useAutomationNames';
import DayPlan from './DayPlan';
import type { IsShown } from './mapGraph';
import { useAutomationMap } from './useAutomationMap';
import { ForOneself } from '@/frontend/access/LookOnly';

const AutomationMap = lazyEssential(() => import('./AutomationMap'), { name: 'AutomationMap', loading: () => <Spinner /> });

const ALL = 'all';
const OWN = 'own';
const packageChoice = (name: string) => `package:${name}`;

export interface PlanTabProps {
  view: 'day' | 'map';
  /** As "2026-12-24". Missing for today. */
  day?: string;
  onDay: (day: string | null) => void;
  /** Followed on the map. */
  openId?: string;
  onOpen: (id: string) => void;
  onFollow: (id: string | null) => void;
  onList: () => void;
  entries?: readonly PlannedExecutionListEntry[];
  paused?: boolean;
  entryOf: (id: string) => PlannedExecutionListEntry | undefined;
  names: PageNames;
  onPause: Pause;
  /** "Every day at 08:00", as the list says it. */
  whenOf: (id: string) => string | undefined;
  /** Who does its work, as the list says it. */
  whoOf: (id: string) => string | undefined;
}

/** The day and the map show the same automations, so they are read once and share the choice of packages. */
export default function PlanTab({ view, day, onDay, openId, onOpen, onFollow, onList, entries, paused, entryOf, names, onPause, whenOf, whoOf }: PlanTabProps) {
  const { t } = useI18n();
  const { map: loadedMap, problem, read } = useAutomationMap();
  const map = useMemo(() => {
    if (!loadedMap) return undefined;
    if (!entries) return paused === undefined ? loadedMap : { ...loadedMap, paused };
    const byId = new Map(entries.map(entry => [entry.execution.id, entry]));
    return {
      ...loadedMap,
      ...(paused !== undefined ? { paused } : {}),
      executions: loadedMap.executions.map(item => {
        const live = byId.get(item.executionId);
        if (!live) return item;
        const { execution, status, lastRun } = live;
        const hasEnded = Boolean(lastRun && (!item.status.runningSince || lastRun.firedAt >= item.status.runningSince));
        return {
          ...item,
          name: execution.name,
          enabled: execution.enabled,
          pausedUntil: execution.pausedUntil,
          folder: execution.folder,
          status: status.running || !item.status.running || hasEnded ? status : item.status,
        };
      }),
    };
  }, [loadedMap, entries, paused]);
  const [choice, setChoice] = useState(ALL);
  const packages = useMemo(() => [...new Set([
    ...map?.flows.flatMap(({ packageNames }) => packageNames) ?? [],
    ...map?.executions.flatMap(({ packageNames }) => packageNames) ?? [],
  ])].sort((a, b) => a.localeCompare(b)), [map]);
  const isShown = useMemo<IsShown>(() => names =>
    choice === ALL || (choice === OWN ? names.length === 0 : names.some(name => packageChoice(name) === choice)), [choice]);

  const again = <QuietButton size="small" onClick={() => void read()}>{t('common.tryAgain')}</QuietButton>;
  if (!map) {
    if (!problem) return <Spinner />;
    return <EmptyState title={t(problem === 'localOnly' ? 'automations.plan.localOnly' : 'automations.plan.notRead')} action={problem === 'failed' && again} />;
  }
  const filter = packages.length > 0 && (
    <ForOneself>
      <Field
        isLabelHidden
        label={t('ui.list.show')}
        select
        size="small"
        value={choice}
        onChange={({ target }) => setChoice(target.value)}
        sx={{ minWidth: 0, maxWidth: '100%' }}
      >
        <MenuItem value={ALL}>{t('automations.plan.all')}</MenuItem>
        <MenuItem value={OWN}>{t('automations.plan.own')}</MenuItem>
        {packages.map(name => <MenuItem key={name} value={packageChoice(name)}>{name}</MenuItem>)}
      </Field>
    </ForOneself>
  );
  return (
    <>
      {problem && <Alert severity="warning" action={problem === 'failed' && again} sx={{ mb: 2 }}>{t(problem === 'localOnly' ? 'automations.plan.localOnly' : 'automations.page.stale')}</Alert>}
      {view === 'day'
        ? <DayPlan map={map} chosenDay={day} onDay={onDay} isShown={isShown} filter={filter} onOpen={onOpen} entryOf={entryOf} names={names} onPause={onPause} whenOf={whenOf} whoOf={whoOf} />
        : <AutomationMap map={map} isShown={isShown} filter={filter} openId={openId} onFollow={onFollow} onList={onList} nameOf={names.agent} whenOf={whenOf} />}
    </>
  );
}
