import { useChatStore } from '../../store/react';
import type { TalkTarget } from '../types';
import { MeetingNow } from './MeetingNow';
import { useAgentRests } from './useAgentRests';
import { useOtherNotTakenCard } from './useOtherNotTakenCard';
import { PausedCard } from './PausedCard';
import { SecondOpinions, useSecondOpinions } from './SecondOpinions';
import styles from './Cards.module.css';

/** What stands at the end of the talk and belongs to no turn. */
export function useEndCards(chatId: string, onShow: (target: TalkTarget) => void) {
  const opinions = useSecondOpinions(chatId);
  const resumesAt = useChatStore(state => state.rows.get(chatId)?.resumesAt);
  const otherNotTaken = useOtherNotTakenCard(chatId);
  const agentRests = useAgentRests(chatId);
  const isMeeting = useChatStore(state => state.chats.get(chatId)?.setup?.answerer.kind === 'meeting');
  if (!opinions.length && !resumesAt && !otherNotTaken && !agentRests && !isMeeting) return undefined;
  return (
    <div className={styles.end}>
      <SecondOpinions chatId={chatId} opinions={opinions} onShow={onShow} />
      {resumesAt && <PausedCard chatId={chatId} resumesAt={resumesAt} />}
      {otherNotTaken}
      {agentRests}
      {isMeeting && <MeetingNow chatId={chatId} onShow={onShow} />}
    </div>
  );
}
