import { useChatActions, useChatStore, useChatWork } from '../../store/react';
import { useOtherAiMeanwhile } from './OtherAi';
import { useOtherNotTakenCard } from './useOtherNotTakenCard';
import { PausedCard } from './PausedCard';
import { SecondOpinions } from './SecondOpinions';
import styles from './Cards.module.css';

/** What stands at the end of the talk and belongs to no turn. `isAsking`: another AI was just asked. */
export function useEndCards(chatId: string, isAsking: boolean) {
  const { stopSecondOpinion } = useChatActions();
  const opinions = useChatWork(chatId, 'opinions') ?? [];
  const resumesAt = useChatStore(state => state.rows.get(chatId)?.resumesAt);
  const otherNotTaken = useOtherNotTakenCard(chatId);
  const otherAi = useOtherAiMeanwhile(chatId);
  const asksOthers = opinions.length > 0 || isAsking;
  if (!asksOthers && !resumesAt && !otherNotTaken && !otherAi) return undefined;
  return (
    <div className={styles.end}>
      {asksOthers && (
        <SecondOpinions opinions={opinions} isAsking={isAsking} onStop={id => stopSecondOpinion(chatId, id)} />
      )}
      {resumesAt && <PausedCard chatId={chatId} resumesAt={resumesAt} />}
      {otherNotTaken}
      {otherAi && <div>{otherAi}</div>}
    </div>
  );
}
