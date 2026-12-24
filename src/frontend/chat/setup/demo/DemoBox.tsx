'use client';

import { useImperativeHandle, useRef, type Ref } from 'react';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../../store/react';
import { isSomebody } from '../answerers';
import { levelWords } from '../LevelChooser';
import styles from './Demo.module.css';

/** The least a message box can be: words that are kept, what the chat is set to, and a button that sends. */
export function DemoBox({ ref, draft, setup, isLooking, onSend, onOpenSetup }: {
  ref?: Ref<{ focus(): void; send(): void }>;
  draft: string;
  setup?: ChatSetup;
  isLooking?: boolean;
  onSend: (text: string) => void;
  onOpenSetup: () => void;
}) {
  const { t } = useI18n();
  const { changeDraft, getState } = useChatActions();
  const text = useChatStore(({ drafts }) => drafts.get(draft)?.text ?? '');
  const field = useRef<HTMLTextAreaElement>(null);
  const send = () => {
    const written = getState().drafts.get(draft)?.text ?? '';
    if (written.trim()) onSend(written);
  };
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus(), send }));
  const answerer = setup && isSomebody(setup.answerer)
    ? setup.answerer.name
    : t(isLooking ? 'chat.start.looking' : 'chat.setup.chooseAi');
  return (
    <form
      className={styles.box}
      onSubmit={event => {
        event.preventDefault();
        send();
      }}
    >
      {/* eslint-disable-next-line flujo/ui-text-from-catalogs -- this page is for tests and goes away with them */}
      <textarea ref={field} aria-label="Message" value={text} onChange={event => changeDraft(draft, { text: event.target.value })} />
      <div className={styles.tools}>
        <QuietButton size="small" aria-label={`${t('chat.setup.who')}: ${answerer}`} onClick={() => onOpenSetup()}>
          {[answerer, setup?.folder?.name, setup && t(levelWords[setup.level].name)].filter(Boolean).join(' · ')}
        </QuietButton>
        {/* eslint-disable-next-line flujo/ui-text-from-catalogs -- this page is for tests and goes away with them */}
        <MainButton type="submit" size="small">Send</MainButton>
      </div>
    </form>
  );
}
