'use client';

import { useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TalkTarget } from '../types';
import styles from './Cards.module.css';

const AT_FIRST = 6;

const states: Record<string, 'chat.card.fileNew' | 'chat.card.fileDeleted' | 'chat.card.fileMoved' | undefined> = {
  A: 'chat.card.fileNew', D: 'chat.card.fileDeleted', R: 'chat.card.fileMoved',
};

/** The files the agent made or changed in this turn. */
export function FilesCard({ files, onShow }: {
  files: ReadonlyArray<{ path: string; status: string }>;
  onShow: (target: TalkTarget) => void;
}) {
  const { t, tp } = useI18n();
  const [showsAll, setShowsAll] = useState(false);
  const shown = showsAll ? files : files.slice(0, AT_FIRST);
  const rest = files.length - shown.length;
  return (
    <div className={styles.files}>
      <ul className={styles.list} aria-label={tp('chat.talk.filesChanged', files.length)}>
        {shown.map(({ path, status }) => {
          const state = states[status[0]];
          return (
            <li key={path}>
              <button type="button" className={styles.file} onClick={() => onShow({ kind: 'file', path })}>
                <span className={styles.path}>{path}</span>
                {state && <span className={styles.side}>{t(state)}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {rest > 0 && <QuietButton onClick={() => setShowsAll(true)}>{tp('chat.card.moreFiles', rest)}</QuietButton>}
    </div>
  );
}
