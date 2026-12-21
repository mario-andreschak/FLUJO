'use client';

import React, { useMemo } from 'react';
import { Box, Button, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import CloseRounded from '@mui/icons-material/CloseRounded';
import type { FleetEvent, FleetMachineCreationView, FleetProblem } from '@/shared/types/fleet';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import CreationSteps from './CreationSteps';
import FleetProblemAlert from './FleetProblemAlert';
import KindLogo from './KindLogo';
import { NO_PROGRESS, applyCreationView, applyStepEvent, type CreationProgress } from './cloudSteps';
import { PROVIDER_NAMES } from './fleetText';
import { STATE_COLORS } from './visuals';

/** A creation's progress from what the server reports and every live step event about it. */
export function buildingProgress(creation: FleetMachineCreationView, events: readonly FleetEvent[]): CreationProgress {
  const fromEvents = events.reduce((progress, event) => applyStepEvent(progress, event, creation.creationId), NO_PROGRESS);
  return applyCreationView(fromEvents, creation);
}

export interface BuildingPanelProps {
  creation: FleetMachineCreationView;
  events: readonly FleetEvent[];
  onClose: () => void;
  /** Takes a creation that stopped off the list for good. */
  onRemove: () => void;
  removing: boolean;
  /** Why removing it failed, when it did. */
  removeProblem: FleetProblem | null;
}

/** A cloud machine still being built: which step it is on, and what went wrong if it stopped. */
export default function BuildingPanel({ creation, events, onClose, onRemove, removing, removeProblem }: BuildingPanelProps) {
  const { t } = useI18n();
  const progress = useMemo(() => buildingProgress(creation, events), [creation, events]);
  const withCopy = events.some((event) => event.kind === 'machine.step' && event.creationId === creation.creationId && event.step === 'copy');
  const failed = progress.failed;
  return (
    <Box component="section" aria-label={t('fleet.panel.machineLabel', { name: creation.name })} data-testid="fleet-building-panel" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}>
      <Box
        sx={{
          px: 2.25,
          pt: 2,
          pb: 1.5,
          background: `linear-gradient(160deg, ${alpha(failed ? STATE_COLORS.failed : STATE_COLORS.creating, 0.16)}, transparent 70%)`,
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
          <KindLogo kind={creation.provider} isThis={false} size={48} dimmed={!failed} />
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="h6" component="h2" sx={{ fontWeight: 780, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{creation.name}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
              {failed ? t('fleet.panel.buildFailed', { provider: PROVIDER_NAMES[creation.provider] }) : t('fleet.panel.building', { provider: PROVIDER_NAMES[creation.provider] })}
            </Typography>
          </Box>
          <Tooltip title={t('fleet.panel.close')}>
            <IconButton aria-label={t('fleet.panel.close')} onClick={onClose} sx={{ width: 44, height: 44, mt: -0.75, mr: -0.75 }}>
              <CloseRounded />
            </IconButton>
          </Tooltip>
        </Stack>
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', px: 2.25, py: 2 }}>
        <Stack spacing={2}>
          {!failed && <Typography variant="body2" color="text.secondary">{t('fleet.map.buildingWhy')}</Typography>}
          {progress.problem && <FleetProblemAlert problem={progress.problem} />}
          <CreationSteps progress={progress} withCopy={withCopy} />
          {failed && creation.state !== 'running' && (
            <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
              {removeProblem && <FleetProblemAlert dense problem={removeProblem} />}
              <Button variant="outlined" color="inherit" onClick={onRemove} disabled={removing} startIcon={<ActionIcon.Delete />} sx={{ minHeight: 44 }}>
                {t('fleet.panel.removeFailedBuild')}
              </Button>
            </Stack>
          )}
        </Stack>
      </Box>
    </Box>
  );
}
