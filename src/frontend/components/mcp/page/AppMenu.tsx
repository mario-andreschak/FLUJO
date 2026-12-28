'use client';

import { useState } from 'react';
import { Stack } from '@mui/material';
import { copyText } from '@/frontend/utils/copyText';
import CopyToTeamButton from '@/frontend/components/shared/CopyToTeamButton';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkUrl } from '@/frontend/utils/magicLink';
import { MoreMenu } from '@/frontend/components/ui';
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
  const [folderAnchor, setFolderAnchor] = useState<HTMLElement | null>(null);
  const [copied, setCopied] = useState<boolean>();
  const name = nameOfApp(app);
  return (
    <Stack direction="row" sx={{ flexShrink: 0 }}>
      <CopyToTeamButton kind="mcp-server" itemId={app.name} itemName={name} />
      <MoreMenu
        label={t('ui.list.moreFor', { name })}
        items={[
          ...(actions.restart ? [{ key: 'restart', label: t('apps.do.restart'), onSelect: actions.restart }] : []),
          { key: 'star', label: t(app.favorite ? 'ui.list.unstar' : 'ui.list.star'), onSelect: actions.star },
          { key: 'folder', label: t('ui.list.folder'), onSelect: (button) => setFolderAnchor(button ?? null) },
          { key: 'link', label: t(copied === undefined ? 'magicLink.copy' : copied ? 'magicLink.copied' : 'magicLink.copyFailed'), onSelect: () => void copyText(magicLinkUrl({ kind: 'mcp-server', id: app.name })).then(setCopied), onlyLooks: true },
          { key: 'delete', label: t('ui.list.delete'), onSelect: actions.remove },
        ]}
      />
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
