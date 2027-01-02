'use client';

import { useEffect, useRef, useState } from 'react';
import CloseRounded from '@mui/icons-material/CloseRounded';
import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import { IconButton } from '@mui/material';
import { attachmentStatusText } from '@/frontend/components/Chat/attachmentStatus';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { formatBytes } from '@/shared/chatAttachments/formats';
import type { DraftFile } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import styles from './Files.module.css';

/** The address of the picture on this device, as long as the part is on the page. */
function usePicture({ id, type, reference }: DraftFile): string | undefined {
  const { readDraftFile } = useChatActions();
  const [address, setAddress] = useState<string>();
  const isPicture = type.startsWith('image/');
  useEffect(() => {
    if (!isPicture) return undefined;
    let made: string | undefined;
    let isOver = false;
    readDraftFile(id).then(bytes => {
      if (isOver) return;
      if (!bytes) {
        setAddress(reference?.href);
        return;
      }
      made = URL.createObjectURL(bytes);
      setAddress(made);
    }, () => {
      if (!isOver) setAddress(reference?.href);
    });
    return () => {
      isOver = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id, isPicture, readDraftFile, reference?.href]);
  return address;
}

interface FileItemProps {
  box: string;
  file: DraftFile;
  isPastedText: boolean;
  onIntoText: (file: DraftFile) => void;
  onRemoved: () => void;
}

function FileItem({ box, file, isPastedText, onIntoText, onRemoved }: FileItemProps) {
  const { t, tp, formatNumber } = useI18n();
  const store = useChatActions();
  const upload = useChatStore(state => state.uploads.get(file.id));
  const picture = usePicture(file);
  const [isBroken, setBroken] = useState(false);
  const { name, size, reference } = file;
  const shownName = name || (file.type.startsWith('image/') ? t('chat.talk.picture') : reference?.href ?? '');
  const share = formatNumber(upload?.share ?? 0, { style: 'percent', maximumFractionDigits: 0 });
  const goesWithChat = [{ uploadId: file.id }];
  const note = attachmentStatusText({ note: reference?.note, stored: goesWithChat }, t, tp, formatNumber)
    ?? (reference && reference.size === undefined && file.type.startsWith('image/') ? t('chat.attachments.image') : formatBytes(size));
  return (
    <li className={styles.file} data-failed={upload?.failed}>
      {picture && !isBroken
        // eslint-disable-next-line @next/next/no-img-element -- the picture is on this device and has no known size
        ? <img className={styles.picture} src={picture} alt="" onError={() => setBroken(true)} />
        : <span className={styles.sign} aria-hidden="true"><InsertDriveFileOutlined fontSize="small" /></span>}
      <span className={styles.words}>
        <CutText component="span" variant="inherit" className={styles.name}>{shownName}</CutText>
        <span className={styles.state}>
          {upload?.problem
            ? t(upload.problem.key as TranslationKey)
            : upload ? (upload.share >= 1 ? t('chat.attachments.reading') : t('chat.box.uploading', { share })) : note}
        </span>
        {upload?.failed && (
          <QuietButton className={styles.act} onClick={() => store.uploadDraftFileAgain(box, file.id)}>
            {t('chat.talk.tryAgain')}
          </QuietButton>
        )}
        {isPastedText && !upload?.failed && (
          <QuietButton className={styles.act} onClick={() => onIntoText(file)}>{t('chat.box.asText')}</QuietButton>
        )}
      </span>
      <IconButton
        className={styles.remove}
        aria-label={t('chat.box.removeFile', { name: shownName })}
        title={t('chat.box.removeFile', { name: shownName })}
        onClick={() => {
          store.removeDraftFile(box, file.id);
          onRemoved();
        }}
      >
        <CloseRounded />
      </IconButton>
      {upload && !upload.failed && (
        <span className={styles.progress} aria-hidden="true"><span style={{ width: `${upload.share * 100}%` }} /></span>
      )}
    </li>
  );
}

interface FilesProps extends Pick<FileItemProps, 'box' | 'onIntoText' | 'onRemoved'> {
  files: readonly DraftFile[];
  /** What a file is called that was made here from a long pasted text. */
  nameOfPastedText: string;
}

export function Files({ files, nameOfPastedText, ...rest }: FilesProps) {
  const { t, tp } = useI18n();
  const [isMore, setIsMore] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const { current } = list;
    if (!current) return undefined;
    const observer = new ResizeObserver(() => setIsMore(current.scrollHeight > current.clientHeight));
    for (const element of [current, ...current.children]) observer.observe(element);
    return () => observer.disconnect();
  }, [files.length]);
  if (!files.length) return null;
  return (
    <>
      {isMore && <p className={styles.count}>{tp('chat.box.withFiles', files.length)}</p>}
      <ul ref={list} className={styles.files} aria-label={t('chat.box.files')}>
        {files.map(file => <FileItem key={file.id} {...rest} file={file} isPastedText={file.name === nameOfPastedText} />)}
      </ul>
    </>
  );
}
