'use client';

import type { ReactElement } from 'react';
import NextLink from 'next/link';
import { Box, Link, Tooltip, Typography } from '@mui/material';
import { isPlainClick, LongList, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetEvent } from '@/shared/types/fleet';
import { STEP_LABELS } from '../cloudSteps';
import { eventMachineId, splitOnName } from '../fleetText';
import { eventLine } from '../problemWords';
import { clock } from './machineWords';
import { withOutages, type Outage } from './outages';
import type { PageParts } from './pageParts';

const FIRST = 5;

const MOST_LETTERS = 40;

/** A name inside a sentence, short enough to leave room for the sentence. */
function ShortName({ name, children }: { name: string; children: (shown: string) => ReactElement }) {
  const letters = [...name];
  if (letters.length <= MOST_LETTERS) return children(name);
  return <Tooltip title={name}>{children(`${letters.slice(0, MOST_LETTERS - 1).join('')}…`)}</Tooltip>;
}

function Line({ event, outage, machineId, page, isAbout }: { event: FleetEvent; outage?: Outage; machineId: string | null; page: PageParts; isAbout: boolean }) {
  const words = useI18n();
  const name = machineId && page.nameOf(machineId);
  const line = outage
    ? words.t(`machines.happened.${outage.kind}`, { from: clock(event.at, words), to: clock(outage.end, words) })
    : eventLine(event, name, words.t, words.locale, (step) => words.t(STEP_LABELS[step]));
  const { before, name: found, after } = splitOnName(line, name);
  const link = name && machineId && !isAbout && (
    <ShortName name={name}>
      {(shown) => (
        <Link component={NextLink} href={page.hrefOf({ kind: 'machine', id: machineId })} underline="hover" onClick={(event) => {
          if (!isPlainClick(event)) return;
          event.preventDefault();
          page.open({ kind: 'machine', id: machineId });
        }}>{shown}</Link>
      )}
    </ShortName>
  );
  return (
    <Box sx={{ display: 'flex', columnGap: 2, py: 0.5, alignItems: 'baseline' }}>
      <Typography component="div" variant="body2" title={line === event.text ? undefined : event.text} sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {found ? <>{before}{link || <ShortName name={found}>{(shown) => <span>{shown}</span>}</ShortName>}{after}</> : <>{link}{link && ' · '}{line}</>}
      </Typography>
      <Typography component="time" dateTime={event.at} variant="body2" color="textSecondary" sx={{ flexShrink: 0 }}>{clock(event.at, words)}</Typography>
    </Box>
  );
}

/** The newest first: of one machine, or of all of them. */
export default function WhatHappened({ page, of }: { page: PageParts; of?: string }) {
  const { t } = useI18n();
  const names = new Map([page.thisMachine, ...page.machines].map(({ machineId, name }) => [machineId, name]));
  const lines = withOutages(page.events)
    .flatMap(({ event, outage }) => {
      const machineId = eventMachineId(event, names);
      return event.kind === 'rpc' || (of && machineId !== of) ? [] : [{ event, outage, machineId }];
    })
    .toReversed();
  if (lines.length === 0) return null;
  return (
    <Section title={t('machines.happened.title')}>
      <LongList items={lines} itemKey={({ event }) => event.id} first={FIRST}>
        {({ event, outage, machineId }) => <Line event={event} outage={outage} machineId={machineId} page={page} isAbout={machineId === of} />}
      </LongList>
    </Section>
  );
}
