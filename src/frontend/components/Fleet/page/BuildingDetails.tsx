'use client';

import { useId, useMemo } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { DetailsHead } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetEvent, FleetMachineCreationView } from '@/shared/types/fleet';
import { NO_PROGRESS, applyCreationView, applyStepEvent, type CreationProgress } from '../cloudSteps';
import CreationSteps from '../sheets/CreationSteps';
import FleetProblemAlert from '../FleetProblemAlert';
import { PROVIDER_NAMES } from '../fleetText';

/** A creation's progress from what the server reports and every live step event about it. */
export function buildingProgress(creation: FleetMachineCreationView, events: readonly FleetEvent[]): CreationProgress {
  const fromEvents = events.reduce((progress, event) => applyStepEvent(progress, event, creation.creationId), NO_PROGRESS);
  return applyCreationView(fromEvents, creation);
}

/** A rented machine that is still being made: which step it is on, and what went wrong if it stopped. */
export default function BuildingDetails({ creation, events, isRemoving, onRemove }: {
  creation: FleetMachineCreationView;
  events: readonly FleetEvent[];
  isRemoving: boolean;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const progress = useMemo(() => buildingProgress(creation, events), [creation, events]);
  const withCopy = events.some((event) => event.kind === 'machine.step' && event.creationId === creation.creationId && event.step === 'copy');
  const { failed, problem } = progress;
  return (
    <Stack component="section" aria-labelledby={id} data-machine={creation.creationId} spacing={2.5}>
      <DetailsHead id={id} name={creation.name} about={t(failed ? 'fleet.panel.buildFailed' : 'fleet.panel.building', { provider: PROVIDER_NAMES[creation.provider] })}>
        {failed && creation.state !== 'running' && (
          <Button variant="outlined" color="inherit" disabled={isRemoving} onClick={onRemove}>{t('fleet.panel.removeFailedBuild')}</Button>
        )}
      </DetailsHead>
      {!failed && <Typography variant="body2" color="textSecondary">{t('fleet.map.buildingWhy')} {t('fleet.cloud.canClose')}</Typography>}
      {problem && <FleetProblemAlert dense problem={problem} />}
      <CreationSteps progress={progress} withCopy={withCopy} />
    </Stack>
  );
}
