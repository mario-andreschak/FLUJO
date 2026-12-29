'use client';

import { useState } from 'react';
import { machineOfError } from '@/frontend/components/Chat/fleetTexts';
import { isAway } from '@/frontend/components/Fleet/problemWords';
import ShowMachine from '@/frontend/components/Fleet/ShowMachine';
import { ButtonRow, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { hasNoChatHere, type ChatSetup } from '@/shared/types/chatPage';
import { problemId, problemOf, type ChatProblem } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { Trouble } from '../Trouble';
import { AnswererField, useAnswerers, type Answerer } from './AnswererField';
import { ErrorDetails } from './ErrorDetails';
import styles from './Cards.module.css';

interface OtherAiProps {
  chatId: string;
  /** The sentence for a no. */
  refused?: TranslationKey;
  onChanged?: () => void;
}

function OtherAi({ chatId, refused, onChanged, onClose }: OtherAiProps & { onClose: () => void }) {
  const { t } = useI18n();
  const { changeSetup, setupOf } = useChatActions();
  const knownSetup = useChatStore(state => state.chats.get(chatId)?.setup);
  const [readSetup, setReadSetup] = useState<ChatSetup>();
  const [readProblem, setReadProblem] = useState<ChatProblem>();
  const setup = knownSetup ?? readSetup;
  const problem = useChatStore(state => state.problems.get(problemId('setup', chatId)));
  const offered = useAnswerers();
  const [chosen, setChosen] = useState<Answerer>();
  const [hasAsked, setAsked] = useState(false);
  const [isSaving, setSaving] = useState(false);
  return (
    <div className={styles.chooser}>
      <AnswererField
        offered={offered}
        label={t('chat.card.whoAnswers')}
        nobody={t('chat.card.choose')}
        chosen={chosen}
        onChoose={setChosen}
      />
      <ButtonRow className={styles.buttons}>
        <MainButton
          disabled={!chosen || isSaving}
          onClick={async () => {
            if (isSaving) return;
            setAsked(true);
            setSaving(true);
            try {
              let base = setup;
              if (!base) {
                try {
                  base = await setupOf(chatId);
                  setReadSetup(base);
                  setReadProblem(undefined);
                } catch (error) {
                  setReadProblem(problemOf(error));
                  return;
                }
              }
              if (!await changeSetup(chatId, { ...base, answerer: chosen! }, refused)) return;
              onClose();
              onChanged?.();
            } finally {
              setSaving(false);
            }
          }}
        >
          {t('chat.card.goOn')}
        </MainButton>
        <QuietButton onClick={onClose}>{t('chat.card.cancel')}</QuietButton>
      </ButtonRow>
      <Trouble problem={hasAsked ? (problem ?? readProblem) : undefined} />
    </div>
  );
}

/** The chat goes on with another AI that knows everything said so far: a button, and once it is pressed the choice. */
export function useOtherAi(props: OtherAiProps) {
  const { t } = useI18n();
  const canChoose = useChatStore(state => !hasNoChatHere(props.chatId)
    && (!state.chats.has(props.chatId) || state.chats.get(props.chatId)?.setup !== undefined));
  const [isChoosing, setChoosing] = useState(false);
  return {
    button: canChoose && <QuietButton onClick={() => setChoosing(true)}>{t('chat.card.useOtherAi')}</QuietButton>,
    choice: canChoose && isChoosing && <OtherAi {...props} onClose={() => setChoosing(false)} />,
  };
}

/** While its AI does not answer, the chat can go on with another one. The choice stays when that AI is asked again meanwhile. */
export function useOtherAiMeanwhile(chatId: string) {
  const isUnanswered = useChatStore(state => {
    const run = state.chats.get(chatId)?.run;
    return run?.retryAt !== undefined || (run?.waitsFor === 'machine' && !run.waitingCall);
  });
  const aiSaid = useChatStore(state => state.chats.get(chatId)?.run?.aiSaid);
  const machine = machineOfError(useChatStore(state => state.chats.get(chatId)?.run?.there));
  const { button, choice } = useOtherAi({ chatId });
  if (choice || !isUnanswered) return choice;
  return (
    <>
      {aiSaid && !isAway(machine?.code) && <ErrorDetails id={`unanswered:${chatId}`} text={aiSaid} />}
      {machine ? <ButtonRow>{button}<ShowMachine away={machine} /></ButtonRow> : button}
    </>
  );
}
