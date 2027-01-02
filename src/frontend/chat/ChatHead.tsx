'use client';

import { useId, useRef, useState } from 'react';
import AccountTreeOutlined from '@mui/icons-material/AccountTreeOutlined';
import FolderOpenRounded from '@mui/icons-material/FolderOpenRounded';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import { IconButton, Tooltip } from '@mui/material';
import { CutText, MenuButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useFocusNext } from '@/frontend/hooks/useFocusNext';
import { saveFile } from '@/frontend/utils/saveFile';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { DetailsButton } from './details/Details';
import { RoomRing } from './details/RoomRing';
import { fileNameOf, writtenTalk } from './exportTalk';
import { actionsFor, NameField, RowMenu, useListActions, type MenuEntry } from './list';
import { ListQuestions } from './list/ListQuestions';
import { canBecomeAgent } from './setup/answerers';
import type { SetupPlace } from './setup/SetupSheet';
import { useChatActions, useChatStore } from './store/react';
import { ViewMenu } from './ViewMenu';
import styles from './ChatPage.module.css';

const nothingMore = () => undefined;

/** One line above the talk: what this chat is, where it works, and what can be done with it. */
export function ChatHead({ chatId, onOpen, onFind, onToBeginning, onOpenSetup, onNotExported }: {
  chatId: string;
  onOpen: (chatId?: string) => void;
  onFind: () => void;
  onToBeginning: () => void;
  onOpenSetup: (place: SetupPlace) => void;
  /** Whether the last try to make a file of the chat did not work. */
  onNotExported: (isSo: boolean) => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const store = useChatActions();
  const row = useChatStore(({ rows }) => rows.get(chatId));
  const asker = useChatStore(({ rows }) => row?.parentConversationId && rows.get(row.parentConversationId));
  const setup = useChatStore(({ chats }) => chats.get(chatId)?.setup);
  const folder = setup?.folder;
  const { actions, question } = useListActions({ openedChat: chatId, addressOf: id => chatAddress(id), onOpen }, nothingMore);
  const renames = useId();
  const [isRenaming, setRenaming] = useState(false);
  const [nameButton, focusName] = useFocusNext();
  const isExporting = useRef(false);
  const [menuAt, setMenuAt] = useState<HTMLElement>();
  const [viewAt, setViewAt] = useState<HTMLElement>();
  if (!row) return <header className={styles.head}><MenuButton /></header>;

  const { branchOf, author } = row;
  const title = row.isMemoryUpkeep ? t('agentPage.kind.maintenance') : row.title;
  const can = actionsFor([row]);
  const exportTalk = async () => {
    if (isExporting.current) return;
    isExporting.current = true;
    onNotExported(false);
    const blob = await writtenTalk(chatId, title, store, i18n).catch(() => undefined);
    if (blob) saveFile({ blob, filename: fileNameOf(title) });
    onNotExported(!blob);
    isExporting.current = false;
  };
  const more: MenuEntry[] = can.has('restore') ? [] : [
    { key: 'find', name: t('chat.find.title'), act: onFind },
    { key: 'beginning', name: t('chat.talk.toBeginning'), act: onToBeginning },
    { key: 'view', name: t('chat.head.view'), act: () => setViewAt(menuAt) },
    { key: 'setup', name: t('chat.head.setup'), act: () => onOpenSetup('setup') },
    ...(setup && canBecomeAgent(setup.answerer)
      ? [{ key: 'agent', name: t('chat.setup.saveAsAgent'), act: () => onOpenSetup('agent') }]
      : []),
    { key: 'export', name: t('chat.head.export'), act: () => void exportTalk() },
  ];

  return (
    <>
      <header className={styles.head}>
      <MenuButton />
      {isRenaming ? (
        <div className={styles.rename}>
          <NameField
            title={row.title}
            onEnd={(title, isByKey) => {
              setRenaming(false);
              if (isByKey) focusName();
              if (title !== undefined) actions.rename(chatId, title);
            }}
          />
        </div>
      ) : (
        <h1 className={styles.title}>
          {can.has('rename') ? (
            <button ref={nameButton} type="button" aria-describedby={renames} onClick={() => setRenaming(true)}>
              <CutText variant="h3">{title}</CutText>
              <span id={renames} hidden>{t('chat.list.rename')}</span>
            </button>
          ) : <CutText variant="h3">{title}</CutText>}
        </h1>
      )}
      {asker && (
        <QuietButton size="small" className={styles.where} onClick={() => onOpen(asker.id)}>
          <CutText variant="inherit">{t('chat.head.askedBy', { name: asker.title })}</CutText>
        </QuietButton>
      )}
      {branchOf?.chat && (
        <QuietButton size="small" className={styles.where} onClick={() => onOpen(branchOf.chat)}>
          <CutText variant="inherit">{t('chat.head.branchOf', { name: branchOf.title })}</CutText>
        </QuietButton>
      )}
      {author && !author.isMe && (
        <span className={styles.where}><CutText variant="inherit">{t('chat.list.by', { name: author.name })}</CutText></span>
      )}
      {folder && (
        <Tooltip title={folder.branch ? `${folder.path} · ${folder.branch}` : folder.path} placement="bottom-start">
          <span className={styles.where}>
            <FolderOpenRounded aria-hidden />
            <span>{folder.name}</span>
            {folder.branch && <AccountTreeOutlined aria-hidden />}
            {folder.branch && <span>{folder.branch}</span>}
          </span>
        </Tooltip>
      )}
      <span className={styles.space} />
      <RoomRing chatId={chatId} />
      <DetailsButton />
      <IconButton
        aria-label={t('chat.list.actionsOf', { name: title })}
        aria-haspopup="menu"
        aria-expanded={menuAt !== undefined || viewAt !== undefined}
        onClick={event => setMenuAt(event.currentTarget)}
      >
        <MoreHorizRounded fontSize="small" />
      </IconButton>
      {menuAt && (
        <RowMenu
          place={{ id: chatId, anchor: menuAt }}
          rows={[row]}
          actions={actions}
          before={more}
          onRename={() => setRenaming(true)}
          onClose={() => setMenuAt(undefined)}
        />
      )}
      {viewAt && <ViewMenu anchor={viewAt} onClose={() => setViewAt(undefined)} />}
      </header>
      <ListQuestions question={question} actions={actions} />
    </>
  );
}
