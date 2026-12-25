'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import { DEFAULT_MEETING_POLICY, type MeetingPlan } from '@/shared/types/meeting';
import { Choice, NumberChoice, wholeOf } from '../Choice';

interface Part {
  plan: MeetingPlan;
  /** Resolves with whether it is saved. */
  onChange: (plan: MeetingPlan) => Promise<boolean>;
}

type Policy = NonNullable<MeetingPlan['policy']>;

const withPolicy = (plan: MeetingPlan, policy: Policy): MeetingPlan => ({ ...plan, policy: { ...plan.policy, ...policy } });

const isCount = (value: number) => Number.isInteger(value) && value > 0;

export function Rounds({ plan, onChange }: Part) {
  const { t, formatNumber } = useI18n();
  return (
    <NumberChoice
      label={t('chat.meeting.rounds')}
      help={t('chat.meeting.roundsHelp')}
      value={plan.policy?.maxRounds}
      standard={formatNumber(DEFAULT_MEETING_POLICY.maxRounds)}
      inputMode="numeric"
      read={wholeOf}
      isRight={isCount}
      wrong={t('chat.meeting.wrongCount')}
      onChange={maxRounds => onChange(withPolicy(plan, { maxRounds }))}
    />
  );
}

/** What most people leave as it is: who leads, how they decide, and what happens when somebody cannot answer. */
export function HowItGoes({ plan, onChange }: Part) {
  const { t } = useI18n();
  const { participants, moderatorParticipantId: leader, policy = {} } = plan;
  const set = (next: Policy) => void onChange(withPolicy(plan, next));
  const lead = (id: string | undefined) => void onChange({
    ...withPolicy(plan, { moderatorMode: !id ? 'none' : leader ? policy.moderatorMode : 'bookends' }),
    moderatorParticipantId: id,
  });
  return (
    <>
      <Choice
        label={t('chat.meeting.leader')}
        help={t('chat.meeting.leaderHelp')}
        standard={t('chat.meeting.nobodyLeads')}
        value={leader}
        choices={participants.map(({ id, name }) => ({ value: id, name }))}
        onChange={lead}
      />
      {leader && (
        <Choice
          label={t('chat.meeting.howTheyLead')}
          standard={t('chat.meeting.leads.bookends')}
          value={policy.moderatorMode === 'facilitated' ? 'facilitated' : undefined}
          choices={[{ value: 'facilitated', name: t('chat.meeting.leads.facilitated') }]}
          onChange={mode => set({ moderatorMode: mode ? 'facilitated' : 'bookends' })}
        />
      )}
      <Choice
        label={t('chat.meeting.decide')}
        help={t('chat.meeting.decideHelp')}
        standard={t('chat.meeting.decide.majority')}
        value={policy.finishThreshold === 'unanimous' ? 'unanimous' : undefined}
        choices={[{ value: 'unanimous', name: t('chat.meeting.decide.unanimous') }]}
        onChange={all => set({ finishThreshold: all ? 'unanimous' : 'majority' })}
      />
      <Choice
        label={t('chat.meeting.cannotAnswer')}
        standard={t('chat.meeting.cannotAnswer.goOn')}
        value={policy.errorStrategy === 'fail-fast' ? 'fail-fast' : undefined}
        choices={[{ value: 'fail-fast', name: t('chat.meeting.cannotAnswer.stop') }]}
        onChange={stops => set({ errorStrategy: stops ? 'fail-fast' : 'collect-all' })}
      />
      <NumberChoice
        label={t('chat.meeting.atOnce')}
        help={t('chat.meeting.atOnceHelp')}
        value={policy.concurrencyLimit}
        standard={t('chat.meeting.atOnce.all')}
        inputMode="numeric"
        read={wholeOf}
        isRight={isCount}
        wrong={t('chat.meeting.wrongCount')}
        onChange={concurrencyLimit => onChange(withPolicy(plan, { concurrencyLimit }))}
      />
    </>
  );
}
