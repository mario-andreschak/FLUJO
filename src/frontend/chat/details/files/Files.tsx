'use client';

import { useMemo, useState } from 'react';
import { Counts } from '@/frontend/components/ChangedFiles/Counts';
import { CutText, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { chatService } from '@/frontend/services/chat';
import { formatBytes } from '@/shared/chatAttachments/formats';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FileChange, FileChanges } from '@/shared/types/earlierFiles';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { withNames } from '../../store';
import { useChatStore } from '../../store/react';
import { EarlierWork, LongList, Quiet, Section, Waiting } from '../pieces';
import { useDetails } from '../place';
import type { PartProps } from '../types';
import { useWork } from '../useWork';
import { fileName, useFiles } from './changes';
import styles from './Files.module.css';

const folderOf = (path: string) => path.slice(0, -fileName(path).length - 1);

function FileRow({ file }: { file: FileChange }) {
  const { t } = useI18n();
  const { openItem } = useDetails();
  const { path, shown, kind } = file;
  return (
    <li>
      <ItemRow
        primary={fileName(shown)}
        secondary={[kind !== 'changed' && t(`files.${kind}`), folderOf(shown)].filter(Boolean).join(' · ') || undefined}
        trailing={<Counts of={file} />}
        onSelect={() => openItem({ kind: 'file', id: path, title: fileName(shown) })}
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
  const { turns, earlier } = useWork(chatId, talk);
  const [goesTo, setGoesTo] = useState<FlujoChatMessage>();
  const points = useMemo(() => turns.flatMap(turn => turn.request ?? []).toReversed(), [turns]);
  if (!points.length && !earlier.areThere) return null;
  return (
    <Section title={t('chat.details.goBack.title')}>
      <Quiet>{t('chat.details.goBack.what')}</Quiet>
      <LongList
        items={points}
        render={({ message, text }) => (
          <li key={message.id} className={styles.point}>
            <span className={styles.words}>
              <CutText lines={2}>{withNames(text).text}</CutText>
              <span className={styles.when}>{formatDate(message.timestamp, { dateStyle: 'short', timeStyle: 'short' })}</span>
            </span>
            <QuietButton size="small" onClick={() => setGoesTo(message)}>{t('chat.talk.goBack')}</QuietButton>
          </li>
        )}
      />
      <EarlierWork label={t('chat.details.goBack.earlier')} earlier={earlier} until="request" />
      {goesTo && talk.renderGoBack(goesTo, () => setGoesTo(undefined))}
    </Section>
  );
}

/** What stands there instead of a list. */
const nothingOf = ({ asBefore, isForgotten, isElsewhere }: FileChanges): TranslationKey =>
  asBefore.length > 0 ? 'files.allAsBefore'
    : isForgotten ? 'chat.details.file.forgotten'
      : isElsewhere ? 'chat.details.file.noneSeen' : 'chat.details.file.none';

/** The files the work changed, the files made for the person, and the way back to an earlier state. */
export default function Files({ chatId, talk }: PartProps) {
  const { t, formatNumber } = useI18n();
  const copy = useFiles(chatId);
  const changes = copy.value;
  const answerer = useChatStore(state => state.chats.get(chatId)?.setup?.answerer.kind);
  const onlyForward = answerer === 'memory' || answerer === 'meeting';
  const hasChanges = Boolean(changes?.files.length);
  return (
    <>
      <Waiting copy={copy} />
      {changes && (
        <Section title={t('chat.details.file.changedTitle', { count: formatNumber(changes.files.length) })}>
          {hasChanges
            ? <LongList items={changes.files} render={file => <FileRow key={file.path} file={file} />} />
            : <Quiet>{t(nothingOf(changes))}</Quiet>}
          {hasChanges && changes.isElsewhere && <Quiet>{t('files.elsewhere')}</Quiet>}
          {changes.goesOn && <Quiet>{t('files.goesOn')}</Quiet>}
        </Section>
      )}
      {changes && changes.made.length > 0 && (
        <Section title={t('chat.details.file.madeTitle', { count: formatNumber(changes.made.length) })}>
          <LongList
            items={changes.made}
            render={file => <MadeFile key={file.id} file={file} />}
          />
        </Section>
      )}
      {!onlyForward && <GoBack chatId={chatId} talk={talk} />}
    </>
  );
}
