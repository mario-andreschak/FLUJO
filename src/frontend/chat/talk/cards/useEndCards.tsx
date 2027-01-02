import { isHeldBeforeStep } from '../../store';
import { useChatStore } from '../../store/react';
import type { TalkTarget } from '../types';
import { HeldCard } from './HeldCard';
import { MeetingNow } from './MeetingNow';
import { useOtherAiMeanwhile } from './OtherAi';
import { useAgentRests } from './useAgentRests';
import { useEndedCard } from './useEndedCard';
import { useOtherNotTakenCard } from './useOtherNotTakenCard';
import { PausedCard } from './PausedCard';
import { useHelpersLine } from './useHelpersLine';
import { useRestingTeam } from './useRestingTeam';
import { SecondOpinions, useSecondOpinions } from './SecondOpinions';
import styles from './Cards.module.css';

/** What stands at the end of the talk and belongs to no turn. */
export function useEndCards(chatId: string, onShow: (target: TalkTarget) => void) {
  const opinions = useSecondOpinions(chatId);
  const resumesAt = useChatStore(state => state.rows.get(chatId)?.resumesAt);
  const otherNotTaken = useOtherNotTakenCard(chatId);
  const otherAi = useOtherAiMeanwhile(chatId);
  const agentRests = useAgentRests(chatId);
  const ended = useEndedCard(chatId);
  const isHeld = useChatStore(state => isHeldBeforeStep(state, chatId));
  const restingTeam = useRestingTeam(chatId, onShow);
  const helpers = useHelpersLine(chatId, onShow);
  const isMeeting = useChatStore(state => state.chats.get(chatId)?.setup?.answerer.kind === 'meeting');
  if (!opinions.length && !resumesAt && !otherNotTaken && !otherAi && !agentRests && !ended && !helpers && !restingTeam && !isHeld && !isMeeting) return undefined;
  return (
    <div className={styles.end}>
      <SecondOpinions chatId={chatId} opinions={opinions} onShow={onShow} />
      {resumesAt && <PausedCard chatId={chatId} resumesAt={resumesAt} />}
      {isHeld && <HeldCard chatId={chatId} onShow={onShow} />}
      {otherNotTaken}
      {otherAi && <div>{otherAi}</div>}
      {agentRests}
      {isMeeting ? <MeetingNow chatId={chatId} onShow={onShow} /> : ended}
      {helpers}
      {restingTeam}
    </div>
  );
}
