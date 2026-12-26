import ChevronLeftRounded from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { IconButton } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { versionsOfMessage } from '@/shared/types/chatPage';
import { useTalk } from './talkContext';
import styles from './ReadingColumn.module.css';

/** The way between the versions of a message the person corrected. */
export function Versions({ messageId }: { messageId: string }) {
  const { t } = useI18n();
  const { versions = [], onOpenVersion } = useTalk();
  const all = versionsOfMessage(versions, messageId);
  const at = all.findIndex(({ message }) => message === messageId);
  if (at < 0) return null;
  const step = (to: number, name: string, icon: React.ReactNode) => (
    <IconButton aria-label={name} disabled={!all[to]} onClick={() => onOpenVersion?.(all[to].chat, all[to].message)}>{icon}</IconButton>
  );
  return (
    <div className={`${styles.actions} ${styles.versions}`} role="group" aria-label={t('chat.talk.versions')}>
      {step(at - 1, t('chat.talk.versionBefore'), <ChevronLeftRounded />)}
      <span>{t('chat.talk.versionOf', { number: at + 1, total: all.length })}</span>
      {step(at + 1, t('chat.talk.versionAfter'), <ChevronRightRounded />)}
    </div>
  );
}
