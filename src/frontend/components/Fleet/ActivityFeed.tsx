'use client';

import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import type { FleetEvent } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { STEP_LABELS } from './cloudSteps';
import { eventMachineId, relativeTime, splitOnName } from './fleetText';
import { eventLine } from './problemWords';
import type { FleetLiveState } from './useFleetOverview';
import { pulseColor } from './visuals';

export interface ActivityFeedProps {
  events: FleetEvent[];
  live: FleetLiveState;
  machineNames: Map<string, string>;
  limit?: number;
  onSelectMachine?: (machineId: string) => void;
}

const LIVE_KEYS = { live: 'fleet.activity.live', connecting: 'fleet.activity.connecting', reconnecting: 'fleet.activity.reconnecting' } as const;
const LIVE_COLORS = { live: '#4ade80', connecting: '#fbbf24', reconnecting: '#fbbf24' } as const;

function MachineLink({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Box
      component="button"
      type="button"
      onClick={onClick}
      sx={{ all: 'unset', cursor: 'pointer', fontWeight: 700, color: 'primary.main', '&:hover, &:focus-visible': { textDecoration: 'underline' } }}
    >
      {name}
    </Box>
  );
}

/** The latest things that happened across the fleet, newest first, in the person's language. */
export default function ActivityFeed({ events, live, machineNames, limit = 30, onSelectMachine }: ActivityFeedProps) {
  const { t, locale, localeInfo } = useI18n();
  const shown = [...events].filter((event) => event.kind !== 'rpc').reverse().slice(0, limit);
  const stepLabel = (step: NonNullable<FleetEvent['step']>) => t(STEP_LABELS[step]);
  return (
    <Box component="section" aria-labelledby="fleet-activity-title" data-testid="fleet-activity">
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
        <Typography id="fleet-activity-title" variant="subtitle2" component="h2" sx={{ fontWeight: 780, flex: 1 }}>{t('fleet.activity.title')}</Typography>
        <Box aria-hidden="true" sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: LIVE_COLORS[live], boxShadow: `0 0 8px ${LIVE_COLORS[live]}` }} />
        <Typography variant="caption" color="text.secondary">{t(LIVE_KEYS[live])}</Typography>
      </Stack>
      {shown.length === 0 && <Typography variant="body2" color="text.secondary">{t('fleet.activity.empty')}</Typography>}
      <Box component="ol" aria-label={t('fleet.activity.title')} sx={{ m: 0, p: 0, listStyle: 'none', display: 'grid', gap: 0.25 }}>
        {shown.map((event) => {
          const machineId = eventMachineId(event, machineNames);
          const name = machineId ? machineNames.get(machineId) ?? null : null;
          const line = eventLine(event, name, t, locale, stepLabel);
          const parts = splitOnName(line, name);
          const link = name && machineId && onSelectMachine ? <MachineLink name={name} onClick={() => onSelectMachine(machineId)} /> : null;
          const color = pulseColor(event);
          return (
            <Box component="li" key={event.id} sx={{ display: 'grid', gridTemplateColumns: '10px 1fr', gap: 1, py: 0.6, alignItems: 'baseline' }}>
              <Box aria-hidden="true" sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: color, mt: 0.5, boxShadow: `0 0 6px ${color}` }} />
              <Box sx={{ minWidth: 0 }}>
                <Typography
                  variant="body2"
                  title={line === event.text ? undefined : event.text}
                  sx={{ lineHeight: 1.4, overflowWrap: 'anywhere', color: event.kind === 'problem' ? 'error.main' : 'text.primary' }}
                >
                  {parts.name ? (
                    <>
                      {parts.before}
                      {link ?? parts.name}
                      {parts.after}
                    </>
                  ) : (
                    <>
                      {link}
                      {link ? ' · ' : ''}
                      {line}
                    </>
                  )}
                </Typography>
                <Typography variant="caption" color="text.secondary">{relativeTime(event.at, localeInfo.languageTag, t)}</Typography>
              </Box>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
