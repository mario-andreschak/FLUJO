'use client';

import type { ReactNode } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { Fold, LongList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { appNameInWords } from '@/frontend/utils/shippedApps';
import type { FleetMachineView, FleetRemoteResources } from '@/shared/types/fleet';
import { SECOND_OPINION_TITLE } from '@/shared/types/meeting';
import FleetProblemAlert from '../FleetProblemAlert';
import { clock } from './machineWords';
import { pathThere } from './thereLinks';
import ThereRow from './ThereRow';
import type { MachineActions } from './useMachineActions';
import type { MachineResources } from './useMachineResources';

interface Thing { id: string; name: string; about?: string; note?: string; path?: string }
interface Kind { title: TranslationKey; things: Thing[]; older?: number; allPath?: string }

const APP_STATES: Record<string, TranslationKey> = { connected: 'machines.app.running', disabled: 'machines.app.off' };

function useKinds() {
  const { t, tp, formatNearTime } = useI18n();
  const dated = <Item extends { id: string; title: string; updatedAt?: string; running?: boolean }>(kind: 'chats' | 'meetings', items: Item[]): Thing[] =>
    items.map(({ id, title, updatedAt, running }) => ({
      id,
      name: title === SECOND_OPINION_TITLE ? t('chat.consult.cardTitle') : title,
      about: updatedAt && clock(updatedAt, { formatNearTime }),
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
        id: name, name: appNameInWords(name, t), about: tp('machines.app.tools', count), note: status && t(APP_STATES[status] ?? 'machines.app.stopped'),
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
  const words = useI18n();
  const { t, tp, formatNumber, formatList } = words;
  const kindsOf = useKinds();
  const { resources, problem, checkedAt, isWaking, wake } = there;
  const { open, wake: { available: canWake } } = machine.controls;
  const row = (thing: Omit<Thing, 'id'>): ReactNode => <ThereRow machine={machine} actions={actions} {...thing} />;

  const knownLast = () => {
    const { resources: counts, lastSeenAt } = machine;
    const kinds = counts && [
      counts.models > 0 && tp('machines.offers.models', counts.models),
      counts.agents > 0 && tp('machines.offers.agents', counts.agents),
      counts.tools > 0 && tp('machines.offers.apps', counts.tools),
    ].filter((kind) => kind !== false);
    return kinds?.length ? [formatList(kinds), lastSeenAt && t('machines.state.asOf', { time: clock(lastSeenAt, words) })].filter(Boolean).join(' · ') : undefined;
  };

  const body = () => {
    if (machine.problem && machine.state !== 'online') {
      return <Typography variant="body2" color="textSecondary">{knownLast() ?? t('machines.has.away')}</Typography>;
    }
    if (resources) {
      return (
        <>
          {problem && checkedAt && <Alert severity="warning" sx={{ mb: 1 }}>{t('machines.has.stale', { time: clock(new Date(checkedAt).toISOString(), words) })}</Alert>}
          {kindsOf(resources).map(({ title, things, older = 0, allPath }) => {
            const count = things.length + older;
            const isMeetings = title === 'machines.has.meetings';
            if (count === 0 && !isMeetings) return null;
            return (
              <Fold key={title} title={t('machines.has.count', { kind: t(title), count: formatNumber(count) })}>
                <Box sx={{ mx: -1 }}>
                  <LongList items={things} itemKey={({ id }) => id}>{row}</LongList>
                  {older > 0 && row({ name: t('machines.has.older', { count: formatNumber(older) }), path: allPath })}
                  {isMeetings && open.available && row({ name: t('chat.meeting.new'), path: '/meetings?new=1' })}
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
        <Typography variant="body2" color="textSecondary">{t(canWake ? 'machines.has.asleep' : 'machines.has.away')}</Typography>
        <QuietButton sx={{ ml: -1.5 }} onClick={() => { void wake(); }}>{t(canWake ? 'machines.has.wake' : 'ui.tryAgain')}</QuietButton>
      </Stack>
    );
  };

  return (
    <Section title={t('machines.has.title')} action={<QuietButton onClick={onUseHere}>{t('fleet.use.open')}</QuietButton>}>
      {body()}
    </Section>
  );
}
