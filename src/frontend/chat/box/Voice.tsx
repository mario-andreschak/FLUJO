'use client';

import { useState } from 'react';
import CheckRounded from '@mui/icons-material/CheckRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import MicNoneRounded from '@mui/icons-material/MicNoneRounded';
import { CircularProgress, IconButton } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { Recorder } from './useRecorder';
import styles from './MessageBox.module.css';

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useInterval(() => setNow(Date.now()), 500);
  const seconds = Math.max(0, Math.floor((now - since) / 1_000));
  return <span className={styles.clock}>{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</span>;
}

export function Voice({ recorder }: { recorder: Recorder }) {
  const { t } = useI18n();
  const { settings } = useStorage();
  const { state, startedAt, start, finish, cancel } = recorder;
  if (settings.speech?.enabled === false) return null;
  if (state === 'idle' || state === 'asking') {
    return (
      <IconButton className={styles.icon} aria-label={t('chat.box.speak')} title={t('chat.box.speak')} onClick={() => void start()}>
        <MicNoneRounded />
      </IconButton>
    );
  }
  return (
    <div className={styles.voice} role="group" aria-label={t('chat.box.speak')}>
      <IconButton className={styles.icon} aria-label={t('chat.box.cancelRecording')} title={t('chat.box.cancelRecording')} onClick={cancel}>
        <CloseRounded />
      </IconButton>
      {state === 'recording' ? (
        <>
          <span className={styles.recording} aria-hidden="true" />
          <Clock since={startedAt} />
          <IconButton className={styles.icon} aria-label={t('chat.box.finishRecording')} title={t('chat.box.finishRecording')} onClick={finish}>
            <CheckRounded />
          </IconButton>
        </>
      ) : (
        <span className={styles.writing} role="status">
          <CircularProgress size={14} color="inherit" aria-hidden="true" />
          {t('chat.box.writingDown')}
        </span>
      )}
    </div>
  );
}
