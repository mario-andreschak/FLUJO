'use client';

import { useState } from 'react';
import { Box, Link, Typography } from '@mui/material';
import { GrowingList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetEvent } from '@/shared/types/fleet';
import { STEP_LABELS } from '../cloudSteps';
import { eventMachineId, splitOnName } from '../fleetText';
import { eventLine } from '../problemWords';
import { clock } from './machineWords';
import type { PageParts } from './pageParts';

const FIRST = 5;

function Line({ event, machineId, page, isAbout }: { event: FleetEvent; machineId: string | null; page: PageParts; isAbout: boolean }) {
  const words = useI18n();
  const name = machineId && page.nameOf(machineId);
  const line = eventLine(event, name, words.t, words.locale, (step) => words.t(STEP_LABELS[step]));
  const { before, name: found, after } = splitOnName(line, name);
  const link = name && machineId && !isAbout && (
    <Link component="button" type="button" underline="hover" sx={{ verticalAlign: 'baseline' }} onClick={() => page.open({ kind: 'machine', id: machineId })}>{name}</Link>
  );
  return (
    <Box component="li" sx={{ display: 'flex', columnGap: 2, py: 0.5, alignItems: 'baseline' }}>
      <Typography component="div" variant="body2" title={line === event.text ? undefined : event.text} sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {found ? <>{before}{link || found}{after}</> : <>{link}{link && ' · '}{line}</>}
      </Typography>
      <Typography component="time" dateTime={event.at} variant="body2" color="textSecondary" sx={{ flexShrink: 0 }}>{clock(event.at, words)}</Typography>
    </Box>
  );
}

/** The newest first: of one machine, or of all of them. */
export default function WhatHappened({ page, of }: { page: PageParts; of?: string }) {
  const { t } = useI18n();
  const [isAll, setIsAll] = useState(false);
  const names = new Map([page.thisMachine, ...page.machines].map(({ machineId, name }) => [machineId, name]));
  const lines = page.events
    .flatMap((event) => {
      const machineId = eventMachineId(event, names);
      return event.kind === 'rpc' || (of && machineId !== of) ? [] : [{ event, machineId }];
    })
    .toReversed();
  if (lines.length === 0) return null;
  return (
    <Section title={t('machines.happened.title')}>
      <GrowingList items={isAll ? lines : lines.slice(0, FIRST)}>
        {({ event, machineId }) => <Line key={event.id} event={event} machineId={machineId} page={page} isAbout={machineId === of} />}
      </GrowingList>
      {!isAll && lines.length > FIRST && <QuietButton size="small" sx={{ ml: -1 }} onClick={() => setIsAll(true)}>{t('machines.happened.more')}</QuietButton>}
    </Section>
  );
}
