'use client';

import { useId } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { DetailsHead, ItemRow, Section, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetSwarmSummary } from '@/shared/types/fleet';
import { MEMBER_STATE_KEYS, roleName } from '../fleetText';
import type { PageParts } from '../page/pageParts';
import { StateWords } from '../page/RowState';
import { progressOf, teamState, teamWho } from '../page/teamWords';

/** A FACTORY team of another machine: what that machine tells about it. Its controls are on that machine. */
export default function FactoryTeamThere({ team, page, isOpening, onOpen }: { team: FleetSwarmSummary; page: PageParts; isOpening: boolean; onOpen: () => void }) {
  const words = useI18n();
  const { t } = words;
  const id = useId();
  const name = page.nameOf(team.machineId) ?? team.machineId;
  return (
    <Stack component="section" aria-labelledby={id} spacing={2.5}>
      <DetailsHead id={id} name={team.title} about={teamWho(team, page.thisMachine.machineId, page.nameOf, words)}>
        <Button variant="outlined" color="inherit" disabled={isOpening} onClick={onOpen}>{t('fleet.swarm.openOn', { name })}</Button>
      </DetailsHead>
      <Stack spacing={0.5}>
        <StateWords shown={teamState(team, words)} />
        <Typography variant="body2" color="textSecondary">{t('machines.team.tasksDone', { ...progressOf(team) })}</Typography>
        <Typography variant="body2" color="textSecondary">{t('fleet.swarm.controlsThere', { name })}</Typography>
      </Stack>
      <Section title={t('ultrateam.members')}>
        <Box component="ul" sx={{ listStyle: 'none', m: 0, mx: -1, p: 0 }}>
          {team.members.map((member) => (
            <li key={member.name}>
              <ItemRow
                primary={member.name}
                secondary={[roleName(member.role, t), member.currentTask, member.lastError].filter(Boolean).join(' · ')}
                state={member.lastError
                  ? <StatusLabel state="failed" label={t(MEMBER_STATE_KEYS[member.state])} />
                  : <Typography component="span" variant="body2" color="textSecondary">{t(MEMBER_STATE_KEYS[member.state])}</Typography>}
              />
            </li>
          ))}
        </Box>
      </Section>
    </Stack>
  );
}
