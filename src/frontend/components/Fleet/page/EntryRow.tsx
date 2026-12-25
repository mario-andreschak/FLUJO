'use client';

import { Box, Checkbox, Typography } from '@mui/material';
import { ItemRow, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetMachineView, FleetSwarmSummary } from '@/shared/types/fleet';
import MachineIcon from './MachineIcon';
import { machineName, machineWhat, type Shown } from './machineWords';
import type { Entry } from './machineOrder';
import type { PageParts } from './pageParts';
import RowState, { ProgressBar, StateWords } from './RowState';
import { progressOf, teamState, teamWho } from './teamWords';

export interface EntryRowProps {
  entry: Entry;
  thisMachine: FleetMachineView;
  /** What this computer says besides its chats, such as changes to look at. */
  thisNote?: string;
  nameOf: (machineId: string) => string | null;
  mattersOf: PageParts['mattersOf'];
  stateOf: (machine: FleetMachineView) => Shown;
  href: string;
  isOpen: boolean;
  /** Set while several are chosen: a click chooses instead of opening. */
  isChosen?: boolean;
  onSelect: () => void;
}

function Name({ children }: { children: string }) {
  return <Typography component="span" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{children}</Typography>;
}

function MachineStateIn({ shown, note, waiting }: { shown: Shown; note?: string; waiting: number }) {
  const words = useI18n();
  const detail = note ?? shown.detail;
  return (
    <RowState>
      {waiting > 0 && <div><StatusLabel state="needs-you" label={words.t('machines.state.needsYou', { count: waiting })} /></div>}
      <StateWords shown={shown} />
      {detail && <Typography component="div" variant="body2" color="textSecondary">{detail}</Typography>}
    </RowState>
  );
}

function TeamStateIn({ team }: { team: FleetSwarmSummary }) {
  const words = useI18n();
  const progress = progressOf(team);
  const shown = teamState(team, words);
  const isPlain = shown.state === 'working' && progress.total > 0;
  return (
    <RowState>
      {!isPlain && <StateWords shown={shown} />}
      {progress.total > 0 && (
        <Box sx={{ display: 'grid', gap: 0.5 }}>
          <Typography component="span" variant="body2" color="textSecondary">{words.t('machines.team.tasksDone', { ...progress })}</Typography>
          <ProgressBar {...progress} />
        </Box>
      )}
    </RowState>
  );
}

export default function EntryRow({ entry, thisMachine, thisNote, nameOf, stateOf, mattersOf, href, isOpen, isChosen, onSelect }: EntryRowProps) {
  const words = useI18n();
  const row = (() => {
    switch (entry.kind) {
      case 'machine': {
        const { machine } = entry;
        return {
          icon: machine.kind,
          name: machineName(machine, words),
          about: machineWhat(machine, words, thisMachine.flujoVersion),
          state: <MachineStateIn shown={stateOf(machine)} note={machine.isThis ? thisNote : undefined} waiting={mattersOf(machine.machineId).length} />,
        };
      }
      case 'team': return {
        icon: 'team' as const,
        name: entry.team.title,
        about: teamWho(entry.team, thisMachine.machineId, nameOf, words),
        state: <TeamStateIn team={entry.team} />,
      };
      case 'outside': return { icon: 'outside' as const, name: entry.agent.name, about: entry.agent.card.description || entry.agent.endpointUrl, state: undefined };
    }
  })();
  return (
    <ItemRow
      roomy
      href={isChosen === undefined ? href : undefined}
      checked={isChosen}
      onSelect={onSelect}
      selected={isChosen ?? isOpen}
      leading={isChosen === undefined ? <MachineIcon of={row.icon} /> : <Checkbox aria-hidden="true" checked={isChosen} tabIndex={-1} slotProps={{ input: { tabIndex: -1 } }} sx={{ p: 0.75 }} />}
      primary={<Name>{row.name}</Name>}
      secondary={row.about}
      state={row.state}
    />
  );
}
