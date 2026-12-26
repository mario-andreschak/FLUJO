import { useEffect, useRef } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './ChatList.module.css';

/** The name of a chat while it is changed in its row. Enter and going away keep the new name, Escape the old one. The key ends here: it does not press what gets the focus next. */
export function NameField({ title, onEnd }: {
  title: string;
  /** `isByKey`: the focus was still in the field, and has to go on from it. */
  onEnd: (title: string | undefined, isByKey: boolean) => void;
}) {
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  const ended = useRef(false);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const end = (keep: boolean, isByKey: boolean) => {
    if (ended.current) return;
    ended.current = true;
    const name = field.current?.value.trim();
    onEnd(keep && name && name !== title ? name : undefined, isByKey);
  };

  return (
    <input
      ref={field}
      className={`${styles.nameField} ${styles.touchable}`}
      defaultValue={title}
      aria-label={t('chat.list.newName')}
      autoComplete="off"
      onBlur={() => end(true, false)}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        event.preventDefault();
        end(event.key === 'Enter', true);
      }}
    />
  );
}
