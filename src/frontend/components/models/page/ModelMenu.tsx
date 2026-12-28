'use client';

import { useState } from 'react';
import { Stack } from '@mui/material';
import CopyToTeamButton from '@/frontend/components/shared/CopyToTeamButton';
import { copyText } from '@/frontend/utils/copyText';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkUrl } from '@/frontend/utils/magicLink';
import { MoreMenu, type MoreMenuItem } from '@/frontend/components/ui';
import type { Model } from '@/shared/types/model';
import { folderOf, nameOfModel } from './modelOrder';

export interface ModelActions {
  /** Missing for the one that answers new chats already. */
  useForNewChats?: () => void;
  moveUp?: () => void;
  moveDown?: () => void;
  moveTo?: () => void;
  test?: () => void;
  /** Where a chat with it begins. Missing where a chat without an agent is switched off. */
  chatHref?: string;
  makeAgent: () => void;
  duplicate?: () => void;
  star: () => void;
  setFolder: (folder: string | undefined) => void;
  remove: () => void;
}

/** Everything a person can do with one AI. */
export default function ModelMenu({ model, folders, actions }: { model: Model; folders: string[]; actions: ModelActions }) {
  const { t } = useI18n();
  const [folderAnchor, setFolderAnchor] = useState<HTMLElement | null>(null);
  const [copied, setCopied] = useState<boolean>();
  const name = nameOfModel(model);
  const item = (key: string, label: string, act: (() => void) | undefined): MoreMenuItem[] => act ? [{ key, label, onSelect: act }] : [];

  return (
    <Stack direction="row" sx={{ flexShrink: 0 }}>
      <CopyToTeamButton kind="model" itemId={model.id} itemName={name} />
      <MoreMenu
        label={t('aiModels.do.more', { name })}
        items={[
          ...item('new-chats', t('aiModels.do.newChats'), actions.useForNewChats),
          ...item('up', t('aiModels.do.up'), actions.moveUp),
          ...item('down', t('aiModels.do.down'), actions.moveDown),
          ...item('move-to', t('aiModels.do.moveTo'), actions.moveTo),
          ...item('test', t('aiModels.do.test'), actions.test),
          ...(actions.chatHref ? [{ key: 'chat', label: t('aiModels.do.chat'), href: actions.chatHref } as const] : []),
          ...item('agent', t('aiModels.do.agent'), actions.makeAgent),
          { key: 'star', label: t(model.favorite ? 'ui.list.unstar' : 'ui.list.star'), onSelect: actions.star },
          { key: 'folder', label: t('ui.list.folder'), onSelect: (button) => setFolderAnchor(button ?? null) },
          ...item('duplicate', t('ui.list.duplicate'), actions.duplicate),
          { key: 'link', label: t(copied === undefined ? 'magicLink.copy' : copied ? 'magicLink.copied' : 'magicLink.copyFailed'), onSelect: () => void copyText(magicLinkUrl({ kind: 'model', id: model.id })).then(setCopied), onlyLooks: true },
          { key: 'delete', label: t('ui.list.delete'), onSelect: actions.remove },
        ]}
      />
      <FolderAssignMenu
        anchorEl={folderAnchor}
        open={folderAnchor !== null}
        currentFolder={folderOf(model) || undefined}
        folders={folders}
        onClose={() => setFolderAnchor(null)}
        onAssign={actions.setFolder}
      />
    </Stack>
  );
}
