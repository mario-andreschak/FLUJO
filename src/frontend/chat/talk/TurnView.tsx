"use client";

import { memo, useState } from 'react';
import type { ReactNode } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { MessageActions } from './MessageActions';
import { StreamingAnswer } from './StreamingAnswer';
import { Work } from './Work';
import type {
  MessageActionRequest,
  TalkSlot,
  TalkTurn,
} from './types';
import styles from './ReadingColumn.module.css';

function textOf(message: FlujoChatMessage): string {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content.map(part => {
    if (!part || typeof part !== 'object') return '';
    const value = part as { text?: unknown };
    return typeof value.text === 'string' ? value.text : '';
  }).filter(Boolean).join('\n');
}

function directionOf(text: string): 'rtl' | 'ltr' {
  const firstStrong = text.match(/[A-Za-z\u0590-\u08ff]/)?.[0];
  return firstStrong && /[\u0590-\u08ff]/.test(firstStrong) ? 'rtl' : 'ltr';
}

function MessageContent({
  message,
  streaming,
}: {
  message: FlujoChatMessage;
  streaming: boolean;
}) {
  const { t } = useI18n();
  if (typeof message.content === 'string') {
    return <StreamingAnswer text={message.content} streaming={streaming} />;
  }
  if (!Array.isArray(message.content)) return null;

  return (
    <>
      {message.content.map((part, index) => {
        if (!part || typeof part !== 'object') return null;
        const value = part as {
          type?: string;
          text?: string;
          image_url?: { url?: string };
        };
        if (value.type === 'text' && value.text) {
          return <StreamingAnswer key={`text:${index}`} text={value.text} streaming={streaming} />;
        }
        if (value.type === 'image_url' && value.image_url?.url) {
          return (
            // eslint-disable-next-line @next/next/no-img-element -- chat images can be generated data URLs without a stable remote source
            <img
              key={`image:${index}`}
              src={value.image_url.url}
              alt={t('chat.talk.generatedPicture')}
              className={styles.messageImage}
            />
          );
        }
        return null;
      })}
    </>
  );
}

const MessageBlock = memo(function MessageBlock({
  message,
  mine,
  streaming,
  onAction,
}: {
  message: FlujoChatMessage;
  mine: boolean;
  streaming: boolean;
  onAction?: (request: MessageActionRequest) => void;
}) {
  const { formatDate } = useI18n();
  const [touchOpen, setTouchOpen] = useState(false);
  const text = textOf(message);

  return (
    <article
      role="listitem"
      tabIndex={0}
      dir={directionOf(text)}
      data-talk-block
      data-message-id={message.id}
      data-touch-open={touchOpen || undefined}
      data-testid={`message-${message.id}`}
      className={mine ? styles.myMessageRow : styles.answerRow}
      onPointerUp={event => {
        if (event.pointerType === 'touch') setTouchOpen(open => !open);
      }}
    >
      <div className={mine ? styles.myMessage : styles.answer}>
        <MessageContent message={message} streaming={streaming} />
      </div>
      <time className={styles.messageTime} dateTime={new Date(message.timestamp).toISOString()}>
        {formatDate(message.timestamp, { hour: '2-digit', minute: '2-digit' })}
      </time>
      <MessageActions message={message} canEdit={mine} onAction={onAction} />
    </article>
  );
});

export const TurnView = memo(function TurnView({
  turn,
  openMessageId,
  expanded,
  renderSlot,
  onToggleWork,
  onMessageAction,
}: {
  turn: TalkTurn;
  openMessageId?: string;
  expanded?: boolean;
  renderSlot?: (slot: TalkSlot) => ReactNode;
  onToggleWork?: (turnId: string, open: boolean) => void;
  onMessageAction?: (request: MessageActionRequest) => void;
}) {
  return (
    <div className={styles.turn} role="presentation" data-turn-id={turn.id}>
      {turn.request && (
        <MessageBlock
          message={turn.request}
          mine
          streaming={false}
          onAction={onMessageAction}
        />
      )}
      <Work
        turn={turn}
        expanded={expanded}
        onToggle={open => onToggleWork?.(turn.id, open)}
      />
      {turn.answers.map(answer => (
        <MessageBlock
          key={answer.id}
          message={answer}
          mine={false}
          streaming={answer.id === openMessageId}
          onAction={onMessageAction}
        />
      ))}
      {turn.slots.map(slot => (
        <div
          key={slot.id}
          className={styles.typedSlot}
          data-talk-slot={slot.kind}
          data-slot-id={slot.id}
        >
          {renderSlot?.(slot)}
        </div>
      ))}
    </div>
  );
}, (previous, next) => (
  previous.turn.signature === next.turn.signature
  && previous.openMessageId === next.openMessageId
  && previous.expanded === next.expanded
  && previous.renderSlot === next.renderSlot
  && previous.onToggleWork === next.onToggleWork
  && previous.onMessageAction === next.onMessageAction
));
