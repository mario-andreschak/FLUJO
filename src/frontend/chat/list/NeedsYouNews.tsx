import { PeopleNewsRows, type usePeopleNews } from '@/frontend/access/PeopleNews';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../store/react';
import { TidyUp } from './TidyUp';
import styles from './ChatList.module.css';

export const NEEDS_YOU_HEADING = 'chat-needs-you';

/** What waits for the person besides chats. The chats that need them follow under the same heading. */
export function NeedsYouNews({ people, onOpen, onPutAway }: {
  people: ReturnType<typeof usePeopleNews>;
  onOpen: (workspace: string) => void;
  onPutAway: (chatIds: readonly string[]) => void;
}) {
  const { t, formatNumber } = useI18n();
  const chats = useChatStore(({ list }) => list.needsYou);
  const waiting = people.count + chats;
  const name = t('chat.list.group.needsYou');
  return (
    <section aria-labelledby={NEEDS_YOU_HEADING}>
      <div className={styles.heading}>
        <h3 id={NEEDS_YOU_HEADING} className={styles.needsYou}><span>{name}</span>{waiting > 0 && <span>· {formatNumber(waiting)}</span>}</h3>
        {chats > 0 && <TidyUp name={name} onPutAway={onPutAway} />}
      </div>
      <div className={styles.news}><PeopleNewsRows {...people} onOpen={onOpen} /></div>
    </section>
  );
}
