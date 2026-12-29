'use client';

import DownloadRounded from '@mui/icons-material/DownloadRounded';
import { IconButton, Tooltip } from '@mui/material';
import { Picture } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { mediaDataUrl, type ModelMediaPart } from '@/shared/types/model/media';
import styles from './Media.module.css';

function addressOf(part: ModelMediaPart): string | undefined {
  const url = mediaDataUrl(part);
  return url?.startsWith('/') ? withWorkspaceUrl(url) : url;
}

/** A picture, a sound, a video or a file of a message. */
export function Media({ part }: { part: ModelMediaPart }) {
  const { t } = useI18n();
  const url = addressOf(part);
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
  return (
    <figure className={styles.frame}>
      <Picture src={url} name={name} className={styles.picture} />
      <figcaption className={styles.tools}>
        <Tooltip title={t('chat.card.download')}>
          <IconButton component="a" href={url} download={part.name ?? ''} aria-label={t('chat.card.download')}>
            <DownloadRounded />
          </IconButton>
        </Tooltip>
      </figcaption>
    </figure>
  );
}

/** What a person sent along: small pictures side by side, and the files in a row below them. */
export function SentMedia({ parts }: { parts: readonly ModelMediaPart[] }) {
  const { t } = useI18n();
  const pictures = parts.flatMap((part) => {
    const url = part.type === 'image' && addressOf(part);
    return url ? [{ url, name: part.name ?? t('chat.talk.picture') }] : [];
  });
  const files = parts.filter(part => part.type !== 'image' || !addressOf(part));
  return (
    <>
      {pictures.length > 0 && (
        <div className={styles.sent}>
          {pictures.map(({ url, name }, index) => <Picture key={index} src={url} name={name} className={styles.tile} />)}
        </div>
      )}
      {files.length > 0 && <div className={styles.sent}>{files.map((part, index) => <Media key={index} part={part} />)}</div>}
    </>
  );
}
