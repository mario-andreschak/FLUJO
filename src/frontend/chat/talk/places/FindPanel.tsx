'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { IconButton, InputBase } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import KeyboardArrowDownRounded from '@mui/icons-material/KeyboardArrowDownRounded';
import KeyboardArrowUpRounded from '@mui/icons-material/KeyboardArrowUpRounded';
import { whoIAm } from '@/frontend/access/accessWatch';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useHits, type Hits } from './useHits';
import styles from './Places.module.css';

/** More hits are painted when somebody gets near the last one. */
const PAINT_AT_ONCE = 50;
const FIRST_PAINT = { from: 0, to: PAINT_AT_ONCE };

const remarks = {
  reading: 'chat.find.partial', silent: 'chat.find.silent', loaded: 'chat.find.onlyLoaded',
} as const satisfies Record<NonNullable<Hits['missing']>, string>;

interface FindPanelProps {
  chatId: string;
  words: string;
  onWords: (words: string) => void;
  onGoTo: (messageId: string) => void;
  onClose: () => void;
}

/** Looks through the whole chat. Without words it lists what the person wrote, to go from one message to the next. */
export function FindPanel({ chatId, words, onWords, onGoTo, onClose }: FindPanelProps) {
  const { t, tp, formatDate, formatNumber } = useI18n();
  const panel = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<string>();
  /** The part of a long list that is on the page: the places around the chosen one, and more as the person comes to them. */
  const [painted, setPainted] = useState(FIRST_PAINT);
  /** Enter was pressed before the answer was there: that is what the person wants from it. */
  const wish = useRef<1 | -1>(undefined);

  const choose = (among: Hits['hits'], index: number) => {
    const hit = among.at(index % among.length);
    if (!hit) return;
    setChosen(hit.messageId);
    const place = among.indexOf(hit);
    setPainted(({ from, to }) => place >= from && place <= to
      ? { from, to: Math.max(to, place + PAINT_AT_ONCE) }
      : { from: Math.max(0, place - PAINT_AT_ONCE), to: place + PAINT_AT_ONCE });
    onGoTo(hit.messageId);
  };
  /** After the menu it was opened from has given the focus back to its button. */
  useEffect(() => field.current?.focus(), []);
  const { found, isSearching } = useHits(chatId, words, answer => {
    if (!wish.current || answer.words !== words.trim()) return;
    choose(answer.hits, wish.current === 1 ? 0 : -1);
    wish.current = undefined;
  });
  const hits = found?.hits ?? [];
  const at = hits.findIndex(({ messageId }) => messageId === chosen);
  useEffect(() => {
    if (chosen) panel.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);
  const go = (step: 1 | -1) => {
    if (isSearching) wish.current = step;
    else choose(hits, at < 0 && step < 0 ? -1 : at + step);
  };

  const moveFocus = (step: 1 | -1) => {
    const stops = [...panel.current!.querySelectorAll<HTMLElement>('input, li > button')];
    stops[Math.min(stops.length - 1, Math.max(0, stops.indexOf(document.activeElement as HTMLElement) + step))].focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    const isInField = event.target instanceof HTMLInputElement;
    if (event.key === 'Escape') onClose();
    else if (event.key === 'ArrowDown') moveFocus(1);
    else if (event.key === 'ArrowUp') moveFocus(-1);
    else if (event.key === 'Enter' && isInField) go(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const count = isSearching ? t('chat.find.searching') : hits.length === 0
    ? t(found?.words ? 'chat.find.nothing' : 'chat.find.noMessages')
    : at >= 0 ? t('chat.find.place', { place: formatNumber(at + 1), count: formatNumber(hits.length) }) : tp('chat.find.count', hits.length);

  return (
    <div ref={panel} role="search" aria-label={t('chat.find.title')} className={styles.find} onKeyDown={onKeyDown}>
      <div className={styles.findRow}>
        <InputBase
          inputRef={field}
          className={styles.findField}
          placeholder={t('chat.find.title')}
          value={words}
          inputProps={{ 'aria-label': t('chat.find.title'), type: 'search', enterKeyHint: 'search' }}
          onChange={event => {
            wish.current = undefined;
            setChosen(undefined);
            setPainted(FIRST_PAINT);
            onWords(event.target.value);
          }}
        />
        <span className={styles.count} role="status">{count}</span>
        <IconButton aria-label={t('chat.find.previous')} disabled={!isSearching && !hits.length} onClick={() => go(-1)}>
          <KeyboardArrowUpRounded />
        </IconButton>
        <IconButton aria-label={t('chat.find.next')} disabled={!isSearching && !hits.length} onClick={() => go(1)}>
          <KeyboardArrowDownRounded />
        </IconButton>
        <IconButton aria-label={t('ui.close')} onClick={onClose}><CloseRounded /></IconButton>
      </div>
      {found?.missing && <p className={styles.note} role="status">{t(remarks[found.missing])}</p>}
      {hits.length > 0 && (
        <ul
          className={styles.hits}
          aria-label={t(found!.words ? 'chat.find.places' : 'chat.find.yourMessages')}
          onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
            const isNearStart = painted.from > 0 && scrollTop <= 2 * clientHeight;
            const isNearEnd = painted.to < hits.length && scrollHeight - scrollTop <= 3 * clientHeight;
            if (isNearStart || isNearEnd) {
              setPainted(({ from, to }) => ({
                from: isNearStart ? Math.max(0, from - PAINT_AT_ONCE) : from,
                to: isNearEnd ? to + PAINT_AT_ONCE : to,
              }));
            }
          }}
        >
          {hits.slice(painted.from, painted.to).map((hit, index) => (
            <li key={hit.messageId}>
              <button
                type="button"
                className={styles.hit}
                aria-current={hit.messageId === chosen || undefined}
                onClick={() => choose(hits, painted.from + index)}
              >
                <span className={styles.hitText} dir="auto">{hit.text}</span>
                <span className={styles.when}>
                  {found!.words && `${t(hit.role === 'user' ? whoIAm() ? 'chat.messages.person' : 'chat.messages.you' : 'chat.messages.agent')} · `}
                  {formatDate(hit.at, { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
