'use client';

import { useId, useState, type MouseEvent } from 'react';
import Link from 'next/link';
import { Divider, IconButton, Menu, MenuItem, Stack } from '@mui/material';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import CopyToTeamButton from '@/frontend/components/shared/CopyToTeamButton';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkUrl } from '@/frontend/utils/magicLink';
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
  const isLookOnly = useIsLookOnly();
  const menuId = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [folderAnchor, setFolderAnchor] = useState<HTMLElement | null>(null);
  const [copied, setCopied] = useState<boolean>();
  const name = nameOfModel(model);
  const doing = (act: () => void) => () => { setAnchor(null); act(); };
  const item = (label: string, act: (() => void) | undefined) => act && !isLookOnly && <MenuItem key={label} onClick={doing(act)}>{label}</MenuItem>;

  return (
    <Stack direction="row" sx={{ flexShrink: 0 }}>
      <CopyToTeamButton kind="model" itemId={model.id} itemName={name} />
      <IconButton
        aria-label={t('aiModels.do.more', { name })}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-controls={anchor ? menuId : undefined}
        onClick={(event: MouseEvent<HTMLElement>) => { setCopied(undefined); setAnchor(event.currentTarget); }}
      >
        <MoreHorizRounded fontSize="small" />
      </IconButton>
      <Menu id={menuId} anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {item(t('aiModels.do.newChats'), actions.useForNewChats)}
        {item(t('aiModels.do.up'), actions.moveUp)}
        {item(t('aiModels.do.down'), actions.moveDown)}
        {item(t('aiModels.do.moveTo'), actions.moveTo)}
        {item(t('aiModels.do.test'), actions.test)}
        {actions.chatHref && <MenuItem component={Link} href={actions.chatHref}>{t('aiModels.do.chat')}</MenuItem>}
        {item(t('aiModels.do.agent'), actions.makeAgent)}
        {!isLookOnly && <Divider />}
        {item(t(model.favorite ? 'aiModels.do.unstar' : 'aiModels.do.star'), actions.star)}
        {item(t('aiModels.do.folder'), () => setFolderAnchor(anchor))}
        {item(t('aiModels.do.duplicate'), actions.duplicate)}
        <MenuItem onClick={() => void copyText(magicLinkUrl({ kind: 'model', id: model.id })).then(setCopied)}>
          <span aria-live="polite">{t(copied === undefined ? 'magicLink.copy' : copied ? 'magicLink.copied' : 'magicLink.copyFailed')}</span>
        </MenuItem>
        {!isLookOnly && <Divider />}
        {item(t('aiModels.do.delete'), actions.remove)}
      </Menu>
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
