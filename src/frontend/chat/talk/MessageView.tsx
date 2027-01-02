'use client';

import { memo, useMemo, useState, type FocusEvent, type MouseEvent, type PointerEvent } from 'react';
import { visuallyHidden } from '@mui/utils';
import { nameOfOther } from '@/frontend/access/people';
import { Face, QuietButton } from '@/frontend/components/ui';
import { awayWords } from '@/frontend/components/Fleet/problemWords';
import ShowMachine from '@/frontend/components/Fleet/ShowMachine';
import { RichText } from '@/frontend/components/ui/RichText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { lazyOptional } from '@/frontend/lazy';
import { causeText, type Words } from '@/frontend/utils/automationText';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MissingApp } from '@/shared/types/mcp/missingApp';
import type { AutomationMessage } from '@/shared/utils/automationMessage';
import type { OwnMessage } from '../store';
import { Media, SentMedia } from './cards/Media';
import { MessageActions } from './MessageActions';
import { byAutomation, mediaOf, noteOf, remarkOf, textOf } from './messageContent';
import { speakerOf } from './speaker';
import { useTalk } from './talkContext';
import { Versions } from './Versions';
import { useWriterWords } from './Writer';
import styles from './ReadingColumn.module.css';

const AllowApp = lazyOptional(() => import('@/frontend/components/mcp/page/AllowApp'), { name: 'AllowApp' });

function Content({ message }: { message: FlujoChatMessage }) {
  const { t } = useI18n();
  const note = noteOf(message);
  const remark = remarkOf(message, t);
  const text = note ? t(note) : textOf(message);
  const media = mediaOf(message);
  return (
    <>
      {text && <RichText text={text} />}
      {message.role === 'user' ? <SentMedia parts={media} /> : media.map((part, index) => <Media key={index} part={part} />)}
      {remark && <p className={styles.remark}>{remark}</p>}
    </>
  );
}

function WorksWithout({ app: { name, why, values = [], away } }: { app: MissingApp }) {
  const { t, formatList, locale } = useI18n();
  if (away) {
    return (
      <p className={styles.worksWithout}>
        {t('chat.messages.worksWithout.away', { name: away.app, reason: awayWords(away, t, locale) })}{' '}
        <ShowMachine away={away} size="small" />
      </p>
    );
  }
  return (
    <p className={styles.worksWithout}>
      {t(`chat.messages.worksWithout.${why}`, { name, values: formatList(values) })}{' '}
      {why === 'approval' && <AllowApp name={name} />}
      <QuietButton
        size="small"
        href={magicLinkPath({ kind: 'mcp-server', id: name })}
        aria-label={why === 'not_here' ? undefined : t('chat.messages.showAppNamed', { name })}
      >
        {t(why === 'not_here' ? 'apps.title' : 'chat.messages.showApp')}
      </QuietButton>
    </p>
  );
}

/** A line of FLUJO in the words of the person. What it says to the AI only is shown as it is. */
function Body({ message }: { message: FlujoChatMessage }) {
  const { t } = useI18n();
  if (message.flujoNotice === 'restarted') return <p>{t('chat.messages.restarted')}</p>;
  if (message.flujoNotice === 'brought_back') return <p>{t('chat.messages.brought_back')}</p>;
  if (message.missingApps) return message.missingApps.map(app => <WorksWithout key={app.name} app={app} />);
  return <Content message={message} />;
}

function useMessageTime(timestamp: number): { time: string; when: string } {
  const { formatDayAndTime, formatNearTime } = useI18n();
  return {
    time: formatNearTime(timestamp),
    when: formatDayAndTime(timestamp),
  };
}

function SendingState({ own, isHeld }: { own: OwnMessage; isHeld?: boolean }) {
  const { t, formatNumber } = useI18n();
  const { onAction } = useTalk();
  const { clientId, state, why, problem, uploaded } = own;
  if (state === 'delivered') return <div className={styles.below} />;
  const isFailed = state === 'failed';
  const isOverSoon = !isFailed && !problem && uploaded === undefined;
  const reason = isFailed && (why ?? problem?.detail);
  const words = () => {
    if (problem) return t(problem.key as TranslationKey);
    if (isFailed) return t('chat.page.messageRefused');
    if (uploaded === undefined) return t('chat.talk.sending');
    if (uploaded >= 1) return t('chat.attachments.reading');
    return t('chat.talk.uploading', { share: formatNumber(uploaded, { style: 'percent', maximumFractionDigits: 0 }) });
  };
  return (
    <div
      className={`${styles.onItsWay} ${isOverSoon ? styles.late : ''}`}
      data-failed={isFailed || undefined}
      role={problem || isFailed ? 'status' : undefined}
    >
      {!(isHeld && isOverSoon) && <span>{words()}</span>}
      <span className={styles.together}>
        {isFailed && <QuietButton onClick={() => onAction('try-again', clientId)}>{t('chat.talk.tryAgain')}</QuietButton>}
        <QuietButton onClick={() => onAction('edit', clientId)}>{t('chat.talk.edit')}</QuietButton>
        {!isFailed && <QuietButton onClick={() => onAction('take-back', clientId)}>{t('chat.box.takeBack')}</QuietButton>}
      </span>
      {reason && <details className={styles.reason}><summary>{t('chat.page.errorDetails')}</summary>{reason}</details>}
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
  /** What it waits for stands below it. */
  isHeld?: boolean;
  /** Who writes it. The name stands above it where somebody else goes on, and screen readers always get it. */
  name?: string;
  isSameAsBefore?: boolean;
  /** The own message it is the answer to. */
  asked?: string;
  /** Its answer is not there yet, so the way to the others stands here. */
  isUnanswered?: boolean;
}

/** "Started by hand · Next: Mon, Dec 28, 08:00". With the date it stays true, whenever the chat is read. */
function startOf({ cause, nextRun }: AutomationMessage, i18n: Words): string {
  const unnamed = { agent: () => undefined, automation: () => undefined, app: () => '' };
  return [
    causeText({ cause, triggerSummary: '' }, i18n, unnamed),
    ...(nextRun ? [i18n.t('automations.state.next', {
      when: i18n.formatDayAndTime(nextRun),
    })] : []),
  ].join(' · ');
}

export const MessageView = memo(function MessageView({ message, as, isOpen, own, isHeld, name, isSameAsBefore = false, asked, isUnanswered }: MessageViewProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { editor, meeting, askingAgain, shownWork } = useTalk();
  const writerWords = useWriterWords();
  const { time, when } = useMessageTime(message.timestamp);
  const automation = useMemo(() => byAutomation(message), [message]);
  const writer = speakerOf(message, i18n) ?? (automation ? startOf(automation, i18n) : name);
  const other = writer === undefined ? nameOfOther(message.writtenBy) : undefined;
  const isToldInFull = shownWork === 'everything' && as !== 'request' && message.role === 'assistant';
  const speaker = isToldInFull ? writerWords(message, writer, time) : other ?? (isSameAsBefore && writer === name ? undefined : writer);
  const [isActive, setActive] = useState(false);
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const isMine = as === 'request' && writer === undefined;
  const kind = message.agentMessage?.kind;
  const isVoice = kind === 'voice' || kind === 'opinion';
  const isAsked = kind === 'asked';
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
        styles.message, isMine || isAsked ? styles.mine : styles[isVoice ? 'voice' : as === 'request' ? 'said' : as],
        isAsked ? styles.asked : '',
        message.disabled ? styles.leftOut : '',
      ].join(' ')}
      onPointerEnter={comeWithMouse}
      onPointerLeave={leaveWithMouse}
      onFocus={() => setActive(true)}
      onBlur={leave}
      onClick={takeFocus}
    >
      <span style={visuallyHidden}>{`${other ?? (isMine ? t('chat.messages.you') : writer ?? t('chat.messages.agent'))}, ${isToldInFull ? writerWords(message, undefined, when) : when}`}</span>
      {speaker && (
        <p className={styles.speaker} aria-hidden="true" title={isToldInFull ? when : undefined}>
          {isVoice && <Face name={speaker} picture={meeting?.pictureOf(speaker)} size={24} />}
          {speaker}
        </p>
      )}
      {!(isAsked && !textOf(message)) && (
        <div className={styles.body}>
          <Body message={message} />
        </div>
      )}
      {automation && (
        <details className={styles.runInfo}>
          <summary>{t('ui.details')}</summary>
          <RichText text={`\`\`\`json\n${automation.info}\n\`\`\``} />
        </details>
      )}
      {message.meetingTo && <p className={styles.remark}>{t('chat.meeting.saidTo', { name: message.meetingTo.name })}</p>}
      {message.disabled && <p className={styles.remark}>{t('chat.talk.leftOut')}</p>}
      {own && <SendingState own={own} isHeld={isHeld} />}
      {hasActions && (
        <div className={styles.below}>
          {isMine && <Versions messageId={message.id} />}
          {isMine && isUnanswered && <Versions messageId={message.id} areAnswers />}
          {asked && <Versions messageId={asked} areAnswers answer={message.id} />}
          {(isActive || menuAt || (asked && askingAgain === asked)) && (
            <>
              <MessageActions message={message} isMine={isMine} asked={asked} menuAt={menuAt} onMenu={setMenuAt} />
              {!isToldInFull && <time className={styles.time} dateTime={new Date(message.timestamp).toISOString()} title={when}>{time}</time>}
            </>
          )}
        </div>
      )}
    </div>
  );
});
