'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { IconButton, InputBase } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import KeyboardArrowDownRounded from '@mui/icons-material/KeyboardArrowDownRounded';
import KeyboardArrowUpRounded from '@mui/icons-material/KeyboardArrowUpRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useHits } from './useHits';
import styles from './Places.module.css';

/** More hits are painted when somebody gets near the last one. */
const PAINT_AT_ONCE = 50;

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
  const [chosen, setChosen] = useState<string>();
  const [painted, setPainted] = useState(PAINT_AT_ONCE);
  const found = useHits(chatId, words);
  const hits = found?.hits ?? [];
  const at = hits.findIndex(({ messageId }) => messageId === chosen);

  const choose = (index: number) => {
    const hit = hits.at(index % hits.length);
    if (!hit) return;
    setChosen(hit.messageId);
    if (hits.indexOf(hit) === painted) setPainted(painted + PAINT_AT_ONCE);
    onGoTo(hit.messageId);
  };
  useEffect(() => {
    if (chosen) panel.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);
  const next = () => choose(at + 1);
  const previous = () => choose(at < 0 ? -1 : at - 1);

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
    else if (event.key === 'Enter' && isInField) (event.shiftKey ? previous : next)();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const count = !found ? '' : hits.length === 0
    ? t(found.words ? 'chat.find.nothing' : 'chat.find.noMessages')
    : at >= 0 ? t('chat.find.place', { place: formatNumber(at + 1), count: formatNumber(hits.length) }) : tp('chat.find.count', hits.length, { count: formatNumber(hits.length) });

  return (
    <div ref={panel} role="search" aria-label={t('chat.find.title')} className={styles.find} onKeyDown={onKeyDown}>
      <div className={styles.findRow}>
        <InputBase
          autoFocus
          className={styles.findField}
          placeholder={t('chat.find.title')}
          value={words}
          inputProps={{ 'aria-label': t('chat.find.title'), type: 'search', enterKeyHint: 'search' }}
          onChange={event => {
            setChosen(undefined);
            setPainted(PAINT_AT_ONCE);
            onWords(event.target.value);
          }}
        />
        <span className={styles.count} role="status">{count}</span>
        <IconButton aria-label={t('chat.find.previous')} disabled={!hits.length} onClick={previous}>
          <KeyboardArrowUpRounded />
        </IconButton>
        <IconButton aria-label={t('chat.find.next')} disabled={!hits.length} onClick={next}>
          <KeyboardArrowDownRounded />
        </IconButton>
        <IconButton aria-label={t('ui.close')} onClick={onClose}><CloseRounded /></IconButton>
      </div>
      {found?.isPartial && <p className={styles.note} role="status">{t('chat.find.partial')}</p>}
      {hits.length > 0 && (
        <ul
          className={styles.hits}
          aria-label={t(found!.words ? 'chat.find.places' : 'chat.find.yourMessages')}
          onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
            if (scrollHeight - scrollTop <= 3 * clientHeight) setPainted(before => Math.min(hits.length, before + PAINT_AT_ONCE));
          }}
        >
          {hits.slice(0, painted).map((hit, index) => (
            <li key={hit.messageId}>
              <button
                type="button"
                className={styles.hit}
                aria-current={hit.messageId === chosen || undefined}
                onClick={() => choose(index)}
              >
                <span className={styles.hitText} dir="auto">{hit.text}</span>
                <span className={styles.when}>
                  {found!.words && `${t(hit.role === 'user' ? 'chat.messages.you' : 'chat.messages.agent')} · `}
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
