'use client';

import { useRef, type KeyboardEvent } from 'react';
import { IconButton } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDetails, type DetailsPart } from './place';
import styles from './Details.module.css';

const everyPart: readonly DetailsPart[] = ['progress', 'files', 'apps', 'steps', 'ai', 'test'];

export const tabId = (part: DetailsPart) => `chat-details-tab-${part}`;
export const PANE_ID = 'chat-details-pane';

function PartTabs() {
  const { t } = useI18n();
  const { part: shown, apps, showPart } = useDetails();
  const list = useRef<HTMLDivElement>(null);
  const parts = everyPart.filter(part => part !== 'apps' || apps.length > 0);
  const move = (event: KeyboardEvent) => {
    const at = parts.indexOf(shown);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: -1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const part = parts.at(to % parts.length)!;
    showPart(part);
    list.current?.querySelector<HTMLElement>(`#${tabId(part)}`)?.focus();
  };
  return (
    <div ref={list} role="tablist" aria-label={t('chat.details.title')} className={styles.tabs} onKeyDown={move}>
      {parts.map(part => (
        <QuietButton
          key={part}
          id={tabId(part)}
          role="tab"
          aria-selected={part === shown}
          aria-controls={PANE_ID}
          tabIndex={part === shown ? 0 : -1}
          className={styles.tab}
          onClick={() => showPart(part)}
        >
          {t(`chat.details.part.${part}`)}
        </QuietButton>
      ))}
    </div>
  );
}

/** The one header of the panel: the parts, or the way back from what was opened in one of them. */
export function DetailsHead() {
  const { t } = useI18n();
  const { path, back, close } = useDetails();
  const item = path.at(-1);
  return (
    <div className={styles.head}>
      {item ? (
        <div className={styles.opened}>
          <IconButton data-way-back aria-label={t('ui.back')} onClick={back}><ArrowBackRounded /></IconButton>
          <CutText component="h2" className={styles.title}>{item.title}</CutText>
        </div>
      ) : <PartTabs />}
      <IconButton aria-label={t('chat.details.close')} onClick={close}><CloseRounded /></IconButton>
    </div>
  );
}
