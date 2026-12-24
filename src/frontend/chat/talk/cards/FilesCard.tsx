'use client';

import DownloadRounded from '@mui/icons-material/DownloadRounded';
import { IconButton } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { useUnfold } from '../Steps';
import type { SavedFile, TalkTarget } from '../types';
import styles from './Cards.module.css';

const AT_FIRST = 6;

const states: Record<string, 'chat.card.fileNew' | 'chat.card.fileDeleted' | 'chat.card.fileMoved' | undefined> = {
  A: 'chat.card.fileNew', D: 'chat.card.fileDeleted', R: 'chat.card.fileMoved',
};

function SavedFiles({ files }: { files: readonly SavedFile[] }) {
  const { t } = useI18n();
  return (
    <ul className={styles.list} aria-label={t('chat.card.savedFiles')}>
      {files.map(({ name, url }) => {
        const address = withWorkspaceUrl(url);
        return (
          <li key={name} className={styles.saved}>
            <a className={styles.file} href={address} target="_blank" rel="noopener">
              <span className={styles.path}>{name}</span>
            </a>
            <IconButton
              component="a"
              href={address}
              download={name}
              aria-label={`${t('chat.card.download')}: ${name}`}
              title={t('chat.card.download')}
            >
              <DownloadRounded />
            </IconButton>
          </li>
        );
      })}
    </ul>
  );
}

/** The files the agent made or changed in this turn, and what it saved with the chat. */
export function FilesCard({ id, files, saved, onShow }: {
  id: string;
  files: ReadonlyArray<{ path: string; status: string }>;
  saved: readonly SavedFile[];
  onShow: (target: TalkTarget) => void;
}) {
  const { t, tp } = useI18n();
  const [showsAll, showAll] = useUnfold([id]);
  const shown = showsAll ? files : files.slice(0, AT_FIRST);
  const rest = files.length - shown.length;
  return (
    <div className={styles.files}>
      {shown.length > 0 && (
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
      )}
      {rest > 0 && <QuietButton onClick={showAll}>{tp('chat.card.moreFiles', rest)}</QuietButton>}
      {saved.length > 0 && <SavedFiles files={saved} />}
    </div>
  );
}
