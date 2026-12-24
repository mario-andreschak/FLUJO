'use client';

import { useRef } from 'react';
import DownloadRounded from '@mui/icons-material/DownloadRounded';
import OpenInFullRounded from '@mui/icons-material/OpenInFullRounded';
import { IconButton, Tooltip } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mediaDataUrl, type ModelMediaPart } from '@/shared/types/model/media';
import styles from './Media.module.css';

/** A picture, a sound, a video or a file of a message. */
export function Media({ part }: { part: ModelMediaPart }) {
  const { t } = useI18n();
  const picture = useRef<HTMLImageElement>(null);
  const url = mediaDataUrl(part);
  if (!url) return part.name ? <span className={styles.file}>{part.name}</span> : null;
  const name = part.name ?? t('chat.talk.picture');
  if (part.type === 'audio') return <audio className={styles.sound} controls src={url} aria-label={part.name} />;
  if (part.type === 'video') return <video className={styles.picture} controls src={url} aria-label={part.name} />;
  if (part.type !== 'image') {
    return (
      <a className={styles.file} href={url} download={part.name ?? ''}>
        <DownloadRounded />
        {part.name ?? t('chat.messages.downloadFile')}
      </a>
    );
  }
  const canGrow = typeof document !== 'undefined' && document.fullscreenEnabled;
  return (
    <figure className={styles.frame}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a picture of a chat has no known size and may be a data URL */}
      <img ref={picture} className={styles.picture} src={url} alt={name} />
      <figcaption className={styles.tools}>
        {canGrow && (
          <Tooltip title={t('chat.card.enlarge')}>
            <IconButton aria-label={t('chat.card.enlarge')} onClick={() => void picture.current?.requestFullscreen()}>
              <OpenInFullRounded />
            </IconButton>
          </Tooltip>
        )}
        <Tooltip title={t('chat.card.download')}>
          <IconButton component="a" href={url} download={part.name ?? ''} aria-label={t('chat.card.download')}>
            <DownloadRounded />
          </IconButton>
        </Tooltip>
      </figcaption>
    </figure>
  );
}
