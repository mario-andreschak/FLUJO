'use client';

import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { NEW_MEETING_PATH } from '@/frontend/components/Meetings/meetingLaunchIntent';
import { Fold, GrowingList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FleetMachineView, FleetRemoteResources } from '@/shared/types/fleet';
import { SECOND_OPINION_TITLE } from '@/shared/types/meeting';
import FleetProblemAlert from '../FleetProblemAlert';
import { controlWhy } from '../fleetText';
import { clock } from './machineWords';
import { pathThere } from './thereLinks';
import ThereRow from './ThereRow';
import type { MachineActions } from './useMachineActions';
import type { MachineResources } from './useMachineResources';

interface Thing { id: string; name: string; about?: string; note?: string; path?: string }
interface Kind { title: TranslationKey; things: Thing[]; older?: number; allPath?: string }

const APP_STATES: Record<string, TranslationKey> = { connected: 'machines.app.running', disabled: 'machines.app.off' };

function useKinds() {
  const { t, tp, formatDate } = useI18n();
  const dated = <Item extends { id: string; title: string; updatedAt?: string; running?: boolean }>(kind: 'chats' | 'meetings', items: Item[]): Thing[] =>
    items.map(({ id, title, updatedAt, running }) => ({
      id,
      name: title === SECOND_OPINION_TITLE ? t('chat.consult.cardTitle') : title,
      about: updatedAt && clock(updatedAt, { formatDate }),
      note: running ? t('machines.works') : undefined,
      path: pathThere(kind, id),
    }));
  return ({ models, agents, personas, tools, chats, meetings, older }: FleetRemoteResources): Kind[] => [
    { title: 'machines.has.models', things: models.map(({ id, name, provider }) => ({ id, name, about: provider })) },
    { title: 'machines.has.agents', things: agents.map(({ id, name }) => ({ id, name, path: pathThere('agents', id) })) },
    { title: 'machines.has.memories', things: personas.map(({ id, name }) => ({ id, name, path: pathThere('personas', id) })) },
    {
      title: 'machines.has.apps',
      things: tools.map(({ name, tools: count, status }) => ({
        id: name, name, about: tp('machines.app.tools', count), note: status && t(APP_STATES[status] ?? 'machines.app.stopped'),
      })),
    },
    { title: 'machines.has.chats', things: dated('chats', chats), older: older?.chats, allPath: '/chat' },
    ...(meetings ? [{ title: 'machines.has.meetings' as const, things: dated('meetings', meetings), older: older?.meetings, allPath: '/meetings' }] : []),
  ];
}

/** Everything another machine has, one line per kind. What is there opens there. */
export default function WhatItHas({ machine, actions, there, onUseHere }: {
  machine: FleetMachineView;
  actions: MachineActions;
  there: MachineResources;
  onUseHere: () => void;
}) {
  const { t, formatNumber } = useI18n();
  const kindsOf = useKinds();
  const { resources, problem, isWaking, wake } = there;
  const { open } = machine.controls;
  const row = (thing: Omit<Thing, 'id'>): ReactNode => <ThereRow machine={machine} actions={actions} {...thing} />;

  const body = () => {
    if (resources) {
      return (
        <>
          {!open.available && <Typography variant="body2" color="textSecondary">{controlWhy(open, t)}</Typography>}
          {kindsOf(resources).map(({ title, things, older = 0, allPath }) => {
            const count = things.length + older;
            const isMeetings = title === 'machines.has.meetings';
            if (count === 0 && !isMeetings) return null;
            return (
              <Fold key={title} title={t('machines.has.count', { kind: t(title), count: formatNumber(count) })}>
                <Box sx={{ mx: -1 }}>
                  <GrowingList items={things}>{(thing) => <li key={thing.id}>{row(thing)}</li>}</GrowingList>
                  {older > 0 && row({ name: t('machines.has.older', { count: formatNumber(older) }), path: allPath })}
                  {isMeetings && open.available && row({ name: t('meetings.new'), path: NEW_MEETING_PATH })}
                </Box>
              </Fold>
            );
          })}
        </>
      );
    }
    if (problem) return <FleetProblemAlert dense problem={problem} onRetry={() => { void wake(); }} retrying={isWaking} />;
    if (machine.state === 'online' || isWaking) return <Spinner />;
    return (
      <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Typography variant="body2" color="textSecondary">{t('machines.has.asleep')}</Typography>
        <QuietButton sx={{ ml: -1.5 }} onClick={() => { void wake(); }}>{t('machines.has.wake')}</QuietButton>
      </Stack>
    );
  };

  return (
    <Section title={t('machines.has.title')} action={<QuietButton onClick={onUseHere}>{t('fleet.use.open')}</QuietButton>}>
      {body()}
    </Section>
  );
}
