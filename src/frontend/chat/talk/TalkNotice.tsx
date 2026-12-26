'use client';

import CloseRounded from '@mui/icons-material/CloseRounded';
import { IconButton } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { messageOf, type ChatPageState, type ChatProblem, type ProblemAbout } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { Trouble } from './Trouble';
import styles from './ChatTalk.module.css';

type Told = readonly [about: ProblemAbout, id: string, problem: ChatProblem];

/** What went wrong in this chat and has no place of its own any more, such as a question that is gone. */
function toldHere(state: ChatPageState, chatId: string): Told | undefined {
  return [...state.problems].map(([key, problem]): Told => {
    const [about, ...id] = key.split(':');
    return [about as ProblemAbout, id.join(':'), problem];
  }).find(([about, id, { chats }]) => {
    if (about === 'messages') return id === chatId;
    if (about === 'message') return messageOf(state, chatId, id) !== undefined;
    const card = about === 'matter' ? state.matters.get(id) : undefined;
    return chats?.includes(chatId) && (!card || card.answeredAt !== undefined);
  });
}

export function TalkNotice({ chatId, problem: own, onClose }: {
  chatId: string;
  /** Said before everything else, until `onClose`. */
  problem?: ChatProblem;
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const { dismissProblem } = useChatActions();
  const [about, id, told] = useChatStore(state => toldHere(state, chatId) ?? []);
  const problem = own ?? told;
  if (!problem) return null;
  return (
    <div className={styles.notice}>
      <Trouble problem={problem} onAgain={problem.again} />
      <IconButton aria-label={t('ui.close')} onClick={own ? onClose : () => dismissProblem(about!, id)}>
        <CloseRounded />
      </IconButton>
    </div>
  );
}
