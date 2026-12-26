'use client';

import { useState, type MouseEvent } from 'react';
import { Divider, IconButton, Menu, MenuItem, Stack } from '@mui/material';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import CopyToTeamButton from '@/frontend/components/shared/CopyToTeamButton';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkUrl } from '@/frontend/utils/magicLink';
import { folderOf, nameOfApp, type AppConfig } from './appFacts';

export interface AppActions {
  /** Missing while the app is off. */
  restart?: () => void;
  star: () => void;
  setFolder: (folder: string | undefined) => void;
  remove: () => void;
}

/** Everything a person can do with one app. */
export default function AppMenu({ app, folders, actions }: { app: AppConfig; folders: string[]; actions: AppActions }) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [folderAnchor, setFolderAnchor] = useState<HTMLElement | null>(null);
  const [copied, setCopied] = useState<boolean>();
  const name = nameOfApp(app);
  const item = (label: string, act: (() => void) | undefined) => act && !isLookOnly && (
    <MenuItem key={label} onClick={() => { setAnchor(null); act(); }}>{label}</MenuItem>
  );

  return (
    <Stack direction="row" sx={{ flexShrink: 0 }}>
      <CopyToTeamButton kind="mcp-server" itemId={app.name} itemName={name} />
      <IconButton
        aria-label={t('ui.list.moreFor', { name })}
        aria-haspopup="menu"
        onClick={(event: MouseEvent<HTMLElement>) => { setCopied(undefined); setAnchor(event.currentTarget); }}
      >
        <MoreHorizRounded fontSize="small" />
      </IconButton>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {item(t('apps.do.restart'), actions.restart)}
        {item(t(app.favorite ? 'ui.list.unstar' : 'ui.list.star'), actions.star)}
        {item(t('ui.list.folder'), () => setFolderAnchor(anchor))}
        <MenuItem onClick={() => void copyText(magicLinkUrl({ kind: 'mcp-server', id: app.name })).then(setCopied)}>
          <span aria-live="polite">{t(copied === undefined ? 'magicLink.copy' : copied ? 'magicLink.copied' : 'magicLink.copyFailed')}</span>
        </MenuItem>
        {!isLookOnly && <Divider />}
        {item(t('ui.list.delete'), actions.remove)}
      </Menu>
      <FolderAssignMenu
        anchorEl={folderAnchor}
        open={folderAnchor !== null}
        currentFolder={folderOf(app) || undefined}
        folders={folders}
        onClose={() => setFolderAnchor(null)}
        onAssign={actions.setFolder}
      />
    </Stack>
  );
}
