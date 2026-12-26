import { MoreMenu } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isNewFailure } from '@/shared/types/chatPage';
import { useChatStore } from '../store/react';
import styles from './ChatList.module.css';

/** Everything that failed goes to its date at once. */
export function TidyUp({ name, onPutAway }: { name: string; onPutAway: (chatIds: readonly string[]) => void }) {
  const { t } = useI18n();
  const failed = useChatStore(({ list, rows }) => list.order.slice(0, list.needsYou).filter(id => isNewFailure(rows.get(id)!)));
  return (
    <span className={styles.tidy}>
      <MoreMenu
        label={t('chat.list.actionsOf', { name })}
        items={failed.length ? [{ key: 'put-away', label: t('chat.list.putAwayFailed'), onSelect: () => onPutAway(failed) }] : []}
      />
    </span>
  );
}
