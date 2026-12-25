'use client';

import { memo, useState, type FocusEvent, type MouseEvent, type PointerEvent } from 'react';
import { visuallyHidden } from '@mui/utils';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MissingApp } from '@/shared/types/mcp/missingApp';
import type { OwnMessage } from '../store';
import { Media } from './cards/Media';
import { MessageActions } from './MessageActions';
import { mediaOf, remarkOf, textOf } from './messageContent';
import { useTalk } from './talkContext';
import { TalkText } from './TalkText';
import styles from './ReadingColumn.module.css';

function Content({ message }: { message: FlujoChatMessage }) {
  const { t } = useI18n();
  const remark = remarkOf(message, t);
  return (
    <>
      <TalkText text={textOf(message)} />
      {mediaOf(message).map((part, index) => <Media key={index} part={part} />)}
      {remark && <p className={styles.remark}>{remark}</p>}
    </>
  );
}

function WorksWithout({ app: { name, why, values = [] } }: { app: MissingApp }) {
  const { t, formatList } = useI18n();
  return (
    <p className={styles.together}>
      {t(`chat.messages.worksWithout.${why}`, { name, values: formatList(values) })}
      <QuietButton href={magicLinkPath({ kind: 'mcp-server', id: name })} aria-label={t('chat.messages.showAppNamed', { name })}>
        {t('chat.messages.showApp')}
      </QuietButton>
    </p>
  );
}

/** A line of FLUJO in the words of the person. What it says to the AI only is shown as it is. */
function Body({ message }: { message: FlujoChatMessage }) {
  const { t } = useI18n();
  if (message.flujoNotice === 'restarted') return <p>{t('chat.messages.restarted')}</p>;
  if (message.missingApps) return message.missingApps.map(app => <WorksWithout key={app.name} app={app} />);
  return <Content message={message} />;
}

/** Who speaks when it is neither the person nor the AI that answers here. */
function useSpeaker({ agentMessage, triggerEvent, goalTurn, flujoNotice }: FlujoChatMessage): string | undefined {
  const { t } = useI18n();
  if (agentMessage) {
    const sender = agentMessage.senderName ?? t('chat.messages.agent');
    return t(agentMessage.kind === 'completion' ? 'chat.messages.agentCompletion' : 'chat.messages.agentMessage', { sender });
  }
  if (triggerEvent) {
    return t('chat.messages.triggerEvent', { server: triggerEvent.executionName ?? triggerEvent.serverName });
  }
  if (goalTurn) return t('chat.messages.goalTurn', { round: goalTurn.round });
  return flujoNotice && t('chat.messages.flujoNotice');
}

function useMessageTime(timestamp: number): { time: string; when: string } {
  const { formatDate } = useI18n();
  return {
    time: formatDate(timestamp, { hour: 'numeric', minute: '2-digit' }),
    when: formatDate(timestamp, { dateStyle: 'full', timeStyle: 'short' }),
  };
}

function SendingState({ own }: { own: OwnMessage }) {
  const { t, formatNumber } = useI18n();
  const { onAction } = useTalk();
  const { clientId, state, problem, uploaded } = own;
  if (state === 'delivered') return <div className={styles.below} />;
  const isFailed = state === 'failed';
  const isOverSoon = !isFailed && !problem && uploaded === undefined;
  const words = () => {
    if (problem) return t(problem.key as TranslationKey);
    if (isFailed) return t('chat.page.messageRefused');
    if (uploaded === undefined) return t('chat.talk.sending');
    return t('chat.talk.uploading', { share: formatNumber(uploaded, { style: 'percent', maximumFractionDigits: 0 }) });
  };
  return (
    <div
      className={`${styles.onItsWay} ${isOverSoon ? styles.late : ''}`}
      data-failed={isFailed || undefined}
      role={problem || isFailed ? 'status' : undefined}
    >
      <span>{words()}</span>
      <span className={styles.together}>
        {isFailed && <QuietButton onClick={() => onAction('try-again', clientId)}>{t('chat.talk.tryAgain')}</QuietButton>}
        <QuietButton onClick={() => onAction('edit', clientId)}>{t('chat.talk.edit')}</QuietButton>
        {!isFailed && <QuietButton onClick={() => onAction('take-back', clientId)}>{t('chat.box.takeBack')}</QuietButton>}
      </span>
    </div>
  );
}

interface MessageViewProps {
  message: FlujoChatMessage;
  /** `words`: what the AI said while it worked. */
  as: 'request' | 'answer' | 'words';
  /** It is being written, so there is nothing to do with it yet. */
  isOpen?: boolean;
  own?: OwnMessage;
}

export const MessageView = memo(function MessageView({ message, as, isOpen, own }: MessageViewProps) {
  const { t } = useI18n();
  const { editor } = useTalk();
  const { time, when } = useMessageTime(message.timestamp);
  const speaker = useSpeaker(message);
  const [isActive, setActive] = useState(false);
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const isMine = as === 'request' && speaker === undefined;
  const hasActions = as !== 'words' && !isOpen && !own;

  const comeWithMouse = ({ pointerType }: PointerEvent<HTMLElement>) => {
    if (pointerType === 'mouse') setActive(true);
  };
  const leaveWithMouse = ({ pointerType, currentTarget }: PointerEvent<HTMLElement>) => {
    if (pointerType === 'mouse') setActive(currentTarget.matches(':focus-visible, :has(:focus-visible)'));
  };
  const leave = (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setActive(false);
  };
  const takeFocus = (event: MouseEvent<HTMLElement>) => {
    const { currentTarget } = event;
    if (!currentTarget.contains(document.activeElement)) currentTarget.focus({ preventScroll: true });
  };

  if (editor?.messageId === message.id) return <div role="listitem" data-message={message.id}>{editor.element}</div>;
  return (
    <div
      role="listitem"
      tabIndex={0}
      data-message={message.id}
      className={[
        styles.message, isMine ? styles.mine : styles[as === 'request' ? 'said' : as],
        message.disabled ? styles.leftOut : '',
      ].join(' ')}
      onPointerEnter={comeWithMouse}
      onPointerLeave={leaveWithMouse}
      onFocus={() => setActive(true)}
      onBlur={leave}
      onClick={takeFocus}
    >
      <span style={visuallyHidden}>{`${isMine ? t('chat.messages.you') : speaker ?? t('chat.messages.agent')}, ${when}`}</span>
      {speaker && <p className={styles.speaker} aria-hidden="true">{speaker}</p>}
      <div className={styles.body}>
        <Body message={message} />
      </div>
      {message.disabled && <p className={styles.remark}>{t('chat.talk.leftOut')}</p>}
      {own && <SendingState own={own} />}
      {hasActions && (
        <div className={styles.below}>
          {(isActive || menuAt) && (
            <>
              <MessageActions message={message} isMine={isMine} menuAt={menuAt} onMenu={setMenuAt} />
              <time className={styles.time} dateTime={new Date(message.timestamp).toISOString()} title={when}>{time}</time>
            </>
          )}
        </div>
      )}
    </div>
  );
});
