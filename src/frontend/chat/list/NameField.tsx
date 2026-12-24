import { useEffect, useRef } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './ChatList.module.css';

/** The name of a chat while it is changed in its row. Enter and going away keep the new name, Escape the old one. */
export function NameField({ title, onEnd }: { title: string; onEnd: (title: string | undefined) => void }) {
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  const ended = useRef(false);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const end = (keep: boolean) => {
    if (ended.current) return;
    ended.current = true;
    const name = field.current?.value.trim();
    onEnd(keep && name && name !== title ? name : undefined);
  };

  return (
    <input
      ref={field}
      className={`${styles.nameField} ${styles.touchable}`}
      defaultValue={title}
      aria-label={t('chat.list.newName')}
      maxLength={200}
      autoComplete="off"
      onBlur={() => end(true)}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') end(true);
        if (event.key === 'Escape') end(false);
      }}
    />
  );
}
