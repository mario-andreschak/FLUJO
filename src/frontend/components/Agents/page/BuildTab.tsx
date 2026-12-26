'use client';

import { useMemo } from 'react';
import ListRounded from '@mui/icons-material/ListRounded';
import MapOutlined from '@mui/icons-material/MapOutlined';
import { Box, IconButton, ToggleButton, ToggleButtonGroup, Typography, useMediaQuery, useTheme } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { ListAndDetails } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { lazyEssential } from '@/frontend/lazy';
import { useAgentEditor } from '../steps/editor';
import AddStep from '../steps/AddStep';
import StepList from '../steps/StepList';
import StepPanel from '../steps/StepPanel';
import { onlyStepOf, stepList } from '../steps/stepTree';

const MapView = lazyEssential(() => import('../map/MapView'), { name: 'MapView', loading: () => <Spinner /> });

type View = 'list' | 'map';

/** The list or the map, on a phone as one button that leads to the other. An agent whose ways cross has only the map. */
export function ViewChoice({ view, onView }: { view?: View; onView: (view: View) => void }) {
  const { t } = useI18n();
  const { agent } = useAgentEditor();
  const hasList = useMemo(() => stepList(agent) !== null, [agent]);
  const shown: View = view === 'map' || !hasList ? 'map' : 'list';
  const isPhone = useMediaQuery(useTheme().breakpoints.down('sm'), { noSsr: true });
  if (isPhone) {
    const other: View = shown === 'map' ? 'list' : 'map';
    return hasList && <IconButton aria-label={t(`agentEdit.${other}`)} onClick={() => onView(other)}>{other === 'map' ? <MapOutlined /> : <ListRounded />}</IconButton>;
  }
  return (
    <ToggleButtonGroup exclusive size="small" value={shown} aria-label={t('agentEdit.view')} onChange={(_event, next: View | null) => { if (next) onView(next); }}>
      <ToggleButton value="list" disabled={!hasList}>{t('agentEdit.list')}</ToggleButton>
      <ToggleButton value="map">{t('agentEdit.map')}</ToggleButton>
    </ToggleButtonGroup>
  );
}

/** The steps, as a list or on a map, and everything about the chosen one beside it. */
export default function BuildTab({ view, shown }: { view?: View; shown?: string }) {
  const { t } = useI18n();
  const { agent, open } = useAgentEditor();
  const items = useMemo(() => stepList(agent), [agent]);
  const isForAll = agent.nodes.some(({ id, data }) => data.type === 'start' && (id === shown || data.properties?.promptTemplate));
  const only = isForAll ? undefined : onlyStepOf(items);
  const isThere = shown !== undefined && (agent.nodes.some(({ id }) => id === shown) || agent.edges.some(({ id }) => id === shown));

  if (view === 'map' || items === null) {
    return (
      <>
        {items === null && <Typography variant="body2" color="textSecondary" sx={{ mb: 1.5 }}>{t('agentEdit.onlyMap')}</Typography>}
        <ListAndDetails
          detailsOpen={isThere}
          onBack={() => open(undefined)}
          list={<Box sx={{ height: 'max(440px, calc(var(--page-height) - 260px))' }}><MapView shown={isThere ? shown : undefined} /></Box>}
          details={isThere && <StepPanel id={shown} />}
        />
      </>
    );
  }
  if (only && (!isThere || agent.nodes.some(({ id }) => id === shown))) {
    return (
      <Box sx={{ maxWidth: 720 }}>
        <StepPanel id={isThere ? shown : only.id} />
        {(!isThere || shown === only.id) && <Box sx={{ mt: 3 }}><AddStep place={{ after: only.id }} /></Box>}
      </Box>
    );
  }
  const first = items.find(item => item.kind === 'step');
  const chosen = isThere ? shown : first?.kind === 'step' ? first.step.id : undefined;
  return (
    <ListAndDetails
      wideDetails
      detailsOpen={isThere}
      suggested={chosen !== undefined}
      onBack={() => open(undefined)}
      list={<StepList items={items} selected={chosen} />}
      details={chosen && <Box sx={{ maxWidth: 720 }}><StepPanel id={chosen} /></Box>}
    />
  );
}
