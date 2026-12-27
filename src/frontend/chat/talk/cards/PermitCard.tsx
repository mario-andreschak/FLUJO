'use client';

import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { waitingWords } from '@/frontend/utils/waitingWords';
import { PERMISSION_ANSWERS } from '@/shared/agentPermissions';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { AskCard } from './Card';
import { useMatter } from './matterCards';

/** FLUJO itself asks whether the agent may do something. One click answers it. */
export function PermitCard({ matter }: { matter: Matter }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { from, problem, answer } = useMatter(matter);
  const [{ permission, skill, options }] = matter.options as MatterOptions['question'];
  const say = (words: string) => () => answer({ action: 'answer', answers: [[words]] });
  const [yes, no] = options;
  return (
    <AskCard
      from={from}
      title={waitingWords({ waitingAbout: { permission, skill }, source: matter.source }, i18n)!}
      why={permission
        ? t(`chat.permission.${permission}Help`)
        : [skill?.description, t('chat.card.aboutSkills')].filter(Boolean).join(' ')}
      problem={problem}
      buttons={permission ? (
        <>
          <MainButton onClick={say(PERMISSION_ANSWERS.agent)}>{t('chat.permission.answer.agent')}</MainButton>
          <QuietButton onClick={say(PERMISSION_ANSWERS.everyone)}>{t('chat.permission.answer.everyone')}</QuietButton>
          <QuietButton onClick={say(PERMISSION_ANSWERS.no)}>{t('chat.permission.answer.no')}</QuietButton>
        </>
      ) : (
        <>
          <MainButton onClick={say(yes)}>{t('chat.question.skillAllow')}</MainButton>
          <QuietButton onClick={say(no)}>{t('chat.question.skillDeny')}</QuietButton>
        </>
      )}
    />
  );
}
