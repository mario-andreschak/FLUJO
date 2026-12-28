import groupBy from 'lodash/groupBy';
import isEqual from 'lodash/isEqual';
import { useMemo, type ReactNode } from 'react';
import { QuietButton, Reason, useFrame } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { newMeeting } from '@/frontend/utils/chatAddresses';
import { chatsWhereSaid } from '../store';
import type { ChatProblem, ProblemAbout } from '../store/state';
import { useChatActions, useChatStore } from '../store/react';
import { sayDayOf, useStartOfToday } from '../store/timeWords';
import type { ListView } from './listView';
import { sourceNames } from './rowFacts';
import styles from './ListHead.module.css';

const ofTheList = ['list', 'rename', 'marks', 'delete', 'restore', 'copy', 'stop', 'again', 'helpers'] satisfies ProblemAbout[];

function Problem({ chats, problem, onDismiss }: { chats: readonly string[]; problem: ChatProblem; onDismiss: () => void }) {
  const { t, tp } = useI18n();
  return (
    <div className={styles.problem} role="alert">
      {chats.length > 0 && <strong>{chats.length > 1 ? tp('chat.list.thisMany', chats.length) : chats[0]}</strong>}
      <div><Reason says={t(problem.key as TranslationKey)} fold={t('chat.page.errorDetails')}>{problem.detail ?? ''}</Reason></div>
      <div><QuietButton size="small" onClick={onDismiss}>{t('ui.close')}</QuietButton></div>
    </div>
  );
}

/** What did not work, with the name of the chat it is about. The same trouble of several chats is said once, and that the opened one did not stop stands at its box. */
export function ListProblems() {
  const { dismissProblem } = useChatActions();
  const problems = useChatStore(state => state.problems);
  const rows = useChatStore(state => state.rows);
  const openedChat = useChatStore(state => state.openedChat);
  const shown = ofTheList.flatMap(about => [...problems]
    .filter(([id]) => id === about || id.startsWith(`${about}:`))
    .map(([id, problem]) => ({ about, id: id.slice(about.length + 1) || undefined, problem })))
    .filter(({ about, id }) => about !== 'stop' || id !== openedChat);
  if (!shown.length) return null;
  return (
    <div className={styles.problems}>
      {Object.entries(groupBy(shown, ({ about, problem: { key, detail } }) => `${about} ${key} ${detail}`)).map(([key, same]) => (
        <Problem
          key={key}
          chats={same.flatMap(({ id }) => id && rows.get(id)?.title || [])}
          problem={same[0].problem}
          onDismiss={() => { for (const { about, id } of same) dismissProblem(about, id); }}
        />
      ))}
    </div>
  );
}

/** Below the chats, where no row moves when it goes. */
export function StillReading() {
  const { t } = useI18n();
  const isReading = useChatStore(state => state.list.isReading);
  return <div role="status">{isReading && <p className={styles.stillReading}>{t('chat.list.readingRest')}</p>}</div>;
}

/** Above the chats: which ones they are, when these are not all. */
export function FoundNote({ view, children }: { view: ListView; children: ReactNode }) {
  const { t, tp, formatDay, formatList, formatNearTime, formatNumber } = useI18n();
  const frame = useFrame();
  const list = useChatStore(state => state.list);
  const said = useChatStore(state => state.said);
  const rows = useChatStore(state => state.rows);
  const isKnown = list.loaded && isEqual(list.query, view.query) && (!list.query.q || said);
  const count = useMemo(() => list.total + chatsWhereSaid({ said, rows, list }).length, [said, rows, list]);
  const found = !isKnown ? t('chat.list.reading')
    : said?.isRefused ? t('chat.list.onlyTitles')
    : said?.more ? t('chat.list.foundAtLeast', { count: formatNumber(count) }) : tp('chat.list.found', count);
  const name = { active: '', all: '', archived: t('chat.list.menu.archived'), deleted: t('chat.list.menu.deleted') };
  const today = useStartOfToday();
  const { view: part = 'active', source, newsFrom, only } = view.filter;

  return (
    <div className={view.isWhole ? undefined : styles.found}>
      <div role="status">
        {!view.isWhole && <span>{[name[part], newsFrom !== undefined && sayDayOf(newsFrom, today, { t, formatDay, formatNearTime }), source && t(sourceNames()[source]!), only && t('chat.list.menu.connected'), found, said?.isReading && t('chat.list.readingOlder')].filter(Boolean).join(' · ')}</span>}
      </div>
      {!view.isWhole && (
        <>
          {view.text === undefined && (
            <QuietButton size="small" onClick={view.showEverything}>{t('chat.list.filter.clear')}</QuietButton>
          )}
          {source === 'meeting' && (
            <QuietButton size="small" href={newMeeting()} onClick={frame?.done}>{t('chat.meeting.new')}</QuietButton>
          )}
          {!!said?.unread.length && (
            <span>{t('chat.list.notAllRead', { chats: formatList(said.unread.map(({ title }) => title)) })}</span>
          )}
          {children}
        </>
      )}
    </div>
  );
}
