'use client';

import { useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { InputBase, Popover, type PopoverActions } from '@mui/material';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isFound, type Option } from './options';
import { OptionList, optionId } from './OptionList';
import { useOptionKeys } from './useOptionKeys';
import styles from './Chooser.module.css';

/** Shorter lists are read at a glance. */
const worthSearching = 8;

interface ChoicesProps {
  label: string;
  options: readonly Option[];
  /** A sentence instead of or above the options, for example while they are read. */
  remark?: ReactNode;
  footer?: ReactNode;
}

export function Choices({ label, options, remark, footer }: ChoicesProps) {
  const { t } = useI18n();
  const listId = useId();
  const [search, setSearch] = useState('');
  const found = options.filter(option => isFound(search, option.name, option.note, option.group));
  const { index, mark, onKey } = useOptionKeys(found);
  const press = (event: KeyboardEvent) => {
    if (event.key !== 'Tab') onKey(event);
  };
  const hasSearch = options.length >= worthSearching;
  return (
    <>
      {hasSearch && (
        <InputBase
          fullWidth
          autoFocus
          className={styles.search}
          value={search}
          placeholder={t('chat.box.searchChoices')}
          onChange={event => setSearch(event.target.value)}
          onKeyDown={press}
          inputProps={{
            role: 'combobox',
            'aria-label': label,
            'aria-expanded': true,
            'aria-controls': listId,
            'aria-activedescendant': found.length ? optionId(listId, index) : undefined,
          }}
        />
      )}
      {remark && <div className={styles.remark}>{remark}</div>}
      <div className={styles.options}>
        <OptionList
          id={listId}
          label={label}
          options={found}
          marked={index}
          onMark={mark}
          onKeyDown={hasSearch ? undefined : press}
        />
        {!found.length && !remark && <p className={styles.remark}>{t('chat.box.nothingFound')}</p>}
      </div>
      {footer && <div className={styles.footer}>{footer}</div>}
    </>
  );
}

export interface ChooserProps {
  /** What is chosen here, for the list and for screen readers. */
  label: string;
  /** What is chosen now. */
  value: string;
  icon?: ReactNode;
  open: boolean;
  onOpen: () => void;
  /** Closed, with or without a choice: the cursor goes back into the text. */
  onClose: () => void;
  className?: string;
  isMissing?: boolean;
  /** Read only while it is open. */
  children: ReactNode;
}

/** One quiet button under the text. It opens its list in place, above the box, also where there is no room for the button. */
export function Chooser({ label, value, icon, open, onOpen, onClose, className, isMissing, children }: ChooserProps) {
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<PopoverActions>(null);
  const standAboveButton = useCallback((content: HTMLElement | null) => {
    if (!content) return undefined;
    const observer = new ResizeObserver(() => popover.current?.updatePosition());
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  const place = () => button.current?.offsetParent ? button.current : button.current?.parentElement ?? null;
  return (
    <>
      <QuietButton
        ref={button}
        className={[styles.button, isMissing ? styles.missing : '', className].join(' ')}
        startIcon={icon}
        aria-label={`${label}: ${value}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onOpen}
      >
        <CutText component="span" variant="inherit">{value}</CutText>
      </QuietButton>
      <Popover
        action={popover}
        open={open}
        onClose={onClose}
        anchorEl={place}
        anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transitionDuration={0}
        disableRestoreFocus
        slotProps={{ paper: { className: styles.paper, 'aria-label': label, role: 'dialog' } }}
      >
        <div ref={standAboveButton} className={styles.content}>{children}</div>
      </Popover>
    </>
  );
}
