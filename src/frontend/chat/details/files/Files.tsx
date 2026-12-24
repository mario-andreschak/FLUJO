'use client';

import { useMemo, useState } from 'react';
import RevertPreviewDialog from '@/frontend/components/Chat/RevertPreviewDialog';
import { CutText, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { formatBytes } from '@/shared/chatAttachments/formats';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { useChatActions } from '../../store/react';
import { LongList, MoreButton, Quiet, Section, Trouble, Waiting } from '../pieces';
import { useDetails } from '../place';
import type { PartProps } from '../types';
import { useWork } from '../useWork';
import { STEPS_AT_ONCE, useFiles, type ChangedFile } from './changes';
import { Counts } from './Counts';
import styles from './Files.module.css';

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

function FileRow({ file }: { file: ChangedFile }) {
  const { t } = useI18n();
  const { openItem } = useDetails();
  const { path, kind } = file;
  return (
    <li>
      <ItemRow
        primary={fileName(path)}
        secondary={[kind !== 'changed' && t(`chat.details.file.${kind}`), folderOf(path)].filter(Boolean).join(' · ') || undefined}
        trailing={<Counts of={file} />}
        onSelect={() => openItem({ kind: 'file', id: path, title: fileName(path) })}
      />
    </li>
  );
}

function MadeFile({ file: { id, conversationId, name, kind, size, origin, uri, producedBy } }: { file: RunResourceEntry }) {
  const { t } = useI18n();
  const title = name ?? producedBy.toolName ?? t('chat.details.file.unnamed');
  const address = kind === 'link' ? origin?.uri ?? uri : chatService.runResourceUrl(conversationId, id);
  const detail = [producedBy.nodeName, kind === 'link' ? address : formatBytes(size)].filter(Boolean).join(' · ');
  const canOpen = kind !== 'link' || /^https?:/i.test(address);
  return (
    <li>
      {canOpen
        ? (
            <a href={address} target="_blank" rel="noreferrer" className={styles.made}>
              {title}
              <span className={styles.when}>{detail}</span>
            </a>
          )
        : <p className={styles.path}>{title} · {detail}</p>}
    </li>
  );
}

/** The messages of the person the files and the talk can go back to, newest first. */
function GoBack({ chatId, talk }: PartProps) {
  const { t, formatDate } = useI18n();
  const { readAgain } = useChatActions();
  const { turns, isWorking, earlier } = useWork(chatId, talk);
  const [messageId, setMessageId] = useState<string>();
  const points = useMemo(() => turns.flatMap(turn => turn.request ?? []).toReversed(), [turns]);
  if (!points.length && !earlier.areThere) return null;
  return (
    <Section title={t('chat.details.goBack.title')}>
      <Quiet>{t(isWorking ? 'chat.details.goBack.wait' : 'chat.details.goBack.what')}</Quiet>
      <LongList
        items={points}
        render={({ messageId: id, text, at }) => (
          <li key={id} className={styles.point}>
            <span className={styles.words}>
              <CutText lines={2}>{text}</CutText>
              <span className={styles.when}>{formatDate(at, { dateStyle: 'short', timeStyle: 'short' })}</span>
            </span>
            <QuietButton size="small" disabled={isWorking} onClick={() => setMessageId(id)}>{t('chat.details.goBack.do')}</QuietButton>
          </li>
        )}
      />
      {earlier.areThere && (
        <MoreButton label={t('chat.details.goBack.earlier')} isBusy={earlier.isBusy} onPress={() => earlier.read('request')} />
      )}
      {earlier.problem && <Trouble says={t('chat.details.notDone')} detail={earlier.problem} />}
      <RevertPreviewDialog
        open={messageId !== undefined}
        conversationId={chatId}
        messageId={messageId ?? null}
        onClose={() => setMessageId(undefined)}
        onReverted={() => readAgain(chatId)}
      />
    </Section>
  );
}

/** The files the work changed, the files made for the person, and the way back to an earlier state. */
export default function Files({ chatId, talk }: PartProps) {
  const { t, tp, formatNumber } = useI18n();
  const [steps, setSteps] = useState(STEPS_AT_ONCE);
  const copy = useFiles(chatId, steps);
  const files = copy.value;
  return (
    <>
      <Waiting copy={copy} />
      {files && (
        <Section title={t('chat.details.file.changedTitle', { count: formatNumber(files.changed.length) })}>
          {files.changed.length > 0
            ? <LongList items={files.changed} render={file => <FileRow key={file.path} file={file} />} />
            : files.gone === 0 && <Quiet>{t('chat.details.file.none')}</Quiet>}
          {files.gone > 0 && <Quiet>{tp('chat.details.file.gone', files.gone)}</Quiet>}
          {files.earlier > 0 && (
            <MoreButton
              label={t('chat.details.showMore', { count: formatNumber(files.earlier) })}
              isBusy={files.steps < steps}
              onPress={() => setSteps(count => count * 2)}
            />
          )}
        </Section>
      )}
      {files && files.made.length > 0 && (
        <Section title={t('chat.details.file.madeTitle', { count: formatNumber(files.made.length) })}>
          <LongList
            items={files.made}
            render={file => <MadeFile key={file.id} file={file} />}
          />
        </Section>
      )}
      <GoBack chatId={chatId} talk={talk} />
    </>
  );
}
