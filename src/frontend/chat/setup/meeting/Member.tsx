'use client';

import { IconButton } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { connectionLine } from '@/frontend/components/models/page/modelFacts';
import { fleetMachineOf } from '@/shared/fleetModels';
import { connectionOf } from '@/shared/types/model/connection';
import { Face, Field, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Member } from '@/shared/utils/meetingPlan';
import { Choice } from '../Choice';
import { useSetupServices } from '../services';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { useTyping } from '../useTyping';
import styles from '../Setup.module.css';

interface MemberFacts {
  /** What a member is, in the words of the person. */
  aboutOf(member: Member): string;
  /** Since when the computer they are on cannot be reached. */
  awayOf(member: Member): string | undefined;
  /** The picture of an agent that has one. */
  pictureOf(member: Member): string | undefined;
}

export function useMemberFacts(members: readonly Member[]): MemberFacts {
  const { t } = useI18n();
  const services = useSetupServices();
  const ais = useReading('ais', services.ais).value;
  const withMemory = useReading('agents with memory', services.agentsWithMemory).value;
  const machineOf = ({ fleet, modelId }: Member) => {
    const model = ais?.find(({ id }) => id === modelId);
    return fleet?.machineId ?? (model && fleetMachineOf(model));
  };
  const awayText = useAwayText(members.map(machineOf));
  return {
    awayOf: member => awayText(machineOf(member)),
    pictureOf: ({ personaId }) => withMemory?.find(({ id }) => id === personaId)?.picture,
    aboutOf({ modelId, personaId, fleet, a2a, behaviorName }) {
      if (personaId) return [t('chat.meeting.agentWithMemory'), behaviorName].filter(Boolean).join(' · ');
      if (fleet) return [t('aiModels.line.otherMachine'), fleet.machineName].filter(Boolean).join(' · ');
      if (a2a) return t('models.outside.provider');
      if (!modelId) return t('chat.meeting.agent');
      const model = ais?.find(({ id }) => id === modelId);
      return model ? connectionLine(connectionOf(model, ais), { t }) : t('chat.meeting.ai');
    },
  };
}

export function MemberRow({ member: { name }, picture, about, away, onOpen, onTakeOut }: {
  member: Member;
  picture?: string;
  about: string;
  away?: string;
  onOpen: () => void;
  onTakeOut: () => void;
}) {
  const { t } = useI18n();
  const takeOut = t('chat.meeting.takeOut', { name });
  return (
    <ItemRow
      leading={<Face name={name} picture={picture} isAway={Boolean(away)} />}
      primary={name}
      secondary={away ? `${away} · ${about}` : about}
      trailing={<IconButton size="small" aria-label={takeOut} title={takeOut} onClick={onTakeOut}><CloseRounded fontSize="small" /></IconButton>}
      onSelect={onOpen}
    />
  );
}

function Ability({ personaId, member, isWorking, onChange }: {
  personaId: string;
  member: Member;
  isWorking: boolean;
  onChange: (member: Member) => void;
}) {
  const { t } = useI18n();
  const { startsOf } = useSetupServices();
  const offered = useReading(personaId, id => startsOf({ kind: 'memory', id, name: '' }));
  return (
    <Loaded from={offered} failed={t('chat.setup.moreNotLoaded')}>
      {abilities => abilities.length > 0 && (
        <Choice
          label={t('chat.setup.ability')}
          help={isWorking ? t('chat.meeting.abilityNextTime') : undefined}
          standard={t('chat.setup.everything')}
          value={abilities.some(({ id }) => id === member.behaviorSlotKey) ? member.behaviorSlotKey : undefined}
          choices={abilities.map(({ id, name }) => ({ value: id, name }))}
          onChange={id => onChange({
            ...member, behaviorSlotKey: id, behaviorName: abilities.find(ability => ability.id === id)?.name,
          })}
        />
      )}
    </Loaded>
  );
}

/** What can be different about one of them in this meeting. */
export function MemberPage({ member, isWorking, onChange, onAgain, onTakeOut }: {
  member: Member;
  /** Whether the meeting goes on right now. */
  isWorking: boolean;
  /** Resolves with whether it is saved. */
  onChange: (member: Member) => Promise<boolean>;
  /** The same one takes part a second time. An agent with memory is only one. */
  onAgain: () => void;
  onTakeOut: () => void;
}) {
  const { t } = useI18n();
  const { name, personaId } = member;
  const typing = useTyping({
    value: name,
    isRight: text => text.trim() !== '',
    onSave: async text => text.trim() === name || onChange({ ...member, name: text.trim() }),
  });
  return (
    <div className={styles.sheet}>
      <Field
        label={t('chat.meeting.name')}
        help={t('chat.meeting.nameHelp')}
        error={typing.isRefused ? t('chat.setup.instructionsNotSaved') : undefined}
        value={typing.text}
        onChange={event => typing.type(event.target.value)}
        onBlur={typing.leave}
      />
      {personaId && <Ability personaId={personaId} member={member} isWorking={isWorking} onChange={next => void onChange(next)} />}
      <div className={styles.actions}>
        {!personaId && <QuietButton onClick={onAgain}>{t('chat.meeting.again')}</QuietButton>}
        <QuietButton onClick={onTakeOut}>{t('chat.meeting.takeOutHere')}</QuietButton>
      </div>
    </div>
  );
}
