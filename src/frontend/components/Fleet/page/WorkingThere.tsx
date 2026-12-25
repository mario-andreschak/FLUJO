'use client';

import { Box, Typography } from '@mui/material';
import { ItemRow, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { SECOND_OPINION_TITLE } from '@/shared/types/meeting';
import type { FleetMachineView } from '@/shared/types/fleet';
import { openedOf } from './machineOrder';
import type { PageParts } from './pageParts';
import { teamState } from './teamWords';
import { pathThere } from './thereLinks';
import ThereRow from './ThereRow';
import type { MachineActions } from './useMachineActions';
import type { MachineResources } from './useMachineResources';

/** The chats, meetings and teams that work on a machine now. */
export default function WorkingThere({ machine, page, actions, there: { resources } }: {
  machine: FleetMachineView;
  page: PageParts;
  actions: MachineActions;
  there: MachineResources;
}) {
  const words = useI18n();
  const { t } = words;
  const teams = page.teams.filter((team) => team.machineId === machine.machineId && !teamState(team, words).isOver);
  const chats = resources?.chats.filter(({ running }) => running) ?? [];
  const meetings = resources?.meetings?.filter(({ running }) => running) ?? [];
  const isQuiet = teams.length + chats.length + meetings.length === 0;
  if (isQuiet && !resources) return null;
  return (
    <Section title={t(machine.isThis ? 'machines.workingHere' : 'machines.workingThere')}>
      {isQuiet ? <Typography variant="body2" color="textSecondary">{t('machines.nothingWorks')}</Typography> : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, mx: -1, p: 0 }}>
          {chats.map(({ id, title }) => (
            <li key={id}><ThereRow machine={machine} actions={actions} name={title} note={t('machines.kind.chat')} path={pathThere('chats', id)} /></li>
          ))}
          {meetings.map(({ id, title }) => (
            <li key={id}>
              <ThereRow
                machine={machine}
                actions={actions}
                name={title === SECOND_OPINION_TITLE ? t('chat.consult.cardTitle') : title}
                note={t('machines.kind.meeting')}
                path={pathThere('meetings', id)}
              />
            </li>
          ))}
          {teams.map((team) => (
            <li key={team.swarmId}>
              <ItemRow
                primary={team.title}
                state={<Typography component="span" variant="body2" color="textSecondary">{t('machines.kind.team')}</Typography>}
                onSelect={() => page.open(openedOf({ kind: 'team', team }, page.thisMachine.machineId))}
              />
            </li>
          ))}
        </Box>
      )}
    </Section>
  );
}
