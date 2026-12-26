'use client';

import { useState } from 'react';
import ArrowUpwardRounded from '@mui/icons-material/ArrowUpwardRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import { ButtonBase, ListItemText, Menu, MenuItem } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeyNames } from '@/frontend/hooks/useKeyNames';
import type { SendMessage } from '@/shared/types/chatPage';
import styles from './MessageBox.module.css';

type When = SendMessage['when'];

interface WhenChoiceProps {
  when: When;
  onChoose: (when: When) => void;
  onClosed: () => void;
}

const choices = ['now', 'after'] as const satisfies readonly When[];

/** When a message goes to an agent that works. */
export function WhenChoice({ when, onChoose, onClosed }: WhenChoiceProps) {
  const { t } = useI18n();
  const [button, setButton] = useState<HTMLElement | null>(null);
  const close = () => {
    setButton(null);
    onClosed();
  };
  return (
    <>
      <QuietButton
        className={styles.when}
        endIcon={<ExpandMoreRounded />}
        aria-label={`${t('chat.box.when')}: ${t(`chat.box.when.${when}`)}`}
        aria-haspopup="menu"
        aria-expanded={button !== null}
        onClick={event => setButton(event.currentTarget)}
      >
        {t(`chat.box.when.${when}.short`)}
      </QuietButton>
      <Menu
        open={button !== null}
        anchorEl={button}
        onClose={close}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transitionDuration={0}
        disableRestoreFocus
      >
        {choices.map(choice => (
          <MenuItem
            key={choice}
            role="menuitemradio"
            aria-checked={choice === when}
            selected={choice === when}
            onClick={() => {
              onChoose(choice);
              close();
            }}
          >
            <ListItemText primary={t(`chat.box.when.${choice}`)} secondary={t(`chat.box.when.${choice}.means`)} />
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

interface SendButtonProps {
  /** Nothing to send, and the agent works. */
  stops: boolean;
  isStopping: boolean;
  isEmpty: boolean;
  onSend: () => void;
  onStop: () => void;
}

export function SendButton({ stops, isStopping, isEmpty, onSend, onStop }: SendButtonProps) {
  const { t } = useI18n();
  const { withKeys } = useKeyNames();
  const name = t(!stops ? 'chat.box.send' : isStopping ? 'chat.box.stopping' : 'chat.box.stop');
  return (
    <ButtonBase
      className={styles.send}
      data-stops={stops || undefined}
      data-empty={(!stops && isEmpty) || undefined}
      aria-label={name}
      title={stops && !isStopping ? withKeys(name, 'Esc') : stops ? name : withKeys(name, 'Enter')}
      aria-busy={isStopping || undefined}
      onPointerDown={event => event.preventDefault()}
      onClick={event => {
        if (!stops) onSend();
        else if (event.detail <= 1) onStop();
      }}
    >
      {stops ? <span className={styles.square} aria-hidden="true" /> : <ArrowUpwardRounded aria-hidden="true" />}
    </ButtonBase>
  );
}
