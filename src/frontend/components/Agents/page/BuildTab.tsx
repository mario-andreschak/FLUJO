'use client';

import { useMemo } from 'react';
import { Box, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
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

/** The steps, as a list or on a map, and everything about the chosen one beside it. */
export default function BuildTab({ view, shown, onView }: { view?: 'list' | 'map'; shown?: string; onView: (view: 'list' | 'map') => void }) {
  const { t } = useI18n();
  const { agent, open } = useAgentEditor();
  const items = useMemo(() => stepList(agent), [agent]);
  const only = onlyStepOf(items);
  const isMap = view === 'map' || items === null;
  const isThere = shown !== undefined && (agent.nodes.some(({ id }) => id === shown) || agent.edges.some(({ id }) => id === shown));
  const first = items?.find(item => item.kind === 'step');
  const chosen = isThere ? shown : first?.kind === 'step' ? first.step.id : undefined;

  const toggle = (
    <ToggleButtonGroup exclusive size="small" value={isMap ? 'map' : 'list'} aria-label={t('agentEdit.view')} onChange={(_event, next: 'list' | 'map' | null) => { if (next) onView(next); }}>
      <ToggleButton value="list" disabled={items === null}>{t('agentEdit.list')}</ToggleButton>
      <ToggleButton value="map">{t('agentEdit.map')}</ToggleButton>
    </ToggleButtonGroup>
  );
  const head = (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', justifyContent: 'flex-end', mb: 1.5 }}>
      {items === null && <Typography variant="body2" color="textSecondary" sx={{ mr: 'auto' }}>{t('agentEdit.onlyMap')}</Typography>}
      {toggle}
    </Box>
  );

  if (isMap) {
    return (
      <>
        {head}
        <ListAndDetails
          detailsOpen={isThere}
          onBack={() => open(undefined)}
          list={<Box sx={{ height: 'max(440px, calc(100dvh - 300px))' }}><MapView shown={isThere ? shown : undefined} /></Box>}
          details={isThere && <StepPanel id={shown} />}
        />
      </>
    );
  }
  if (only && (!isThere || shown === only.id || agent.nodes.some(({ id }) => id === shown))) {
    return (
      <>
        {head}
        <Box sx={{ maxWidth: 720 }}>
          <StepPanel id={isThere ? shown : only.id} />
          {(!isThere || shown === only.id) && <Box sx={{ mt: 3 }}><AddStep place={{ after: only.id }} /></Box>}
        </Box>
      </>
    );
  }
  return (
    <>
      {head}
      <ListAndDetails
        detailsOpen={isThere}
        suggested={chosen !== undefined}
        onBack={() => open(undefined)}
        list={<StepList items={items} selected={chosen} />}
        details={chosen && <StepPanel id={chosen} />}
      />
    </>
  );
}
