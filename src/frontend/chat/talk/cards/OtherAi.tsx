'use client';

import { useState } from 'react';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { problemId } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { AnswererField, type Answerer } from './AnswererField';
import styles from './Cards.module.css';

interface OtherAiProps {
  chatId: string;
  onChanged?: () => void;
}

function OtherAi({ chatId, onChanged, onClose }: OtherAiProps & { onClose: () => void }) {
  const { t } = useI18n();
  const { changeSetup } = useChatActions();
  const setup = useChatStore(state => state.chats.get(chatId)?.setup);
  const problem = useChatStore(state => state.problems.get(problemId('setup', chatId)));
  const [chosen, setChosen] = useState<Answerer>();
  return (
    <div className={styles.chooser}>
      <AnswererField label={t('chat.card.whoAnswers')} nobody={t('chat.card.choose')} chosen={chosen} onChoose={setChosen} />
      <div className={styles.buttons}>
        <MainButton
          disabled={!chosen}
          onClick={async () => {
            if (!await changeSetup(chatId, { ...setup!, answerer: chosen! })) return;
            onClose();
            onChanged?.();
          }}
        >
          {t('chat.card.goOn')}
        </MainButton>
        <QuietButton onClick={onClose}>{t('chat.card.cancel')}</QuietButton>
      </div>
      {problem && <p className={styles.problem} role="alert">{t(problem.key as TranslationKey)}</p>}
    </div>
  );
}

/** The chat goes on with another AI that knows everything said so far: a button, and once it is pressed the choice. */
export function useOtherAi(props: OtherAiProps) {
  const { t } = useI18n();
  const canChoose = useChatStore(state => state.chats.get(props.chatId)?.setup !== undefined);
  const [isChoosing, setChoosing] = useState(false);
  return {
    button: canChoose && <QuietButton onClick={() => setChoosing(true)}>{t('chat.card.useOtherAi')}</QuietButton>,
    choice: canChoose && isChoosing && <OtherAi {...props} onClose={() => setChoosing(false)} />,
  };
}
