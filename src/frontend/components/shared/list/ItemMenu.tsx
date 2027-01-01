"use client";

import { useState } from 'react';
import { Box, Typography } from '@mui/material';
import { MoreMenu, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { copyText } from '@/frontend/utils/copyText';
import { magicLinkUrl, type MagicLinkTarget } from '@/frontend/utils/magicLink';
import FolderAssignMenu from '../FolderAssignMenu';

const COPIED_MS = 4_000;

/** The three dots of an opened thing: the same choices as in the list, its folder and its link. */
export default function ItemMenu({ name, items, folder, folders, onFolder, link }: {
  name: string;
  items: MoreMenuItem[];
  folder: string;
  folders: readonly string[];
  onFolder: (folder: string) => void;
  link?: MagicLinkTarget;
}) {
  const { t } = useI18n();
  const [folderAt, setFolderAt] = useState<HTMLElement | null>(null);
  const [copied, setCopied] = useState<boolean>();
  useTimeout(() => setCopied(undefined), copied === undefined ? null : COPIED_MS);
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
      <MoreMenu
        label={t('ui.list.moreFor', { name })}
        items={[
          ...items,
          { key: 'folder', label: t('ui.list.folder'), onSelect: button => setFolderAt(button ?? null) },
          ...(link ? [{ key: 'link', label: t('magicLink.copy'), onSelect: () => void copyText(magicLinkUrl(link)).then(setCopied), onlyLooks: true }] : []),
        ]}
      />
      <Typography role="status" variant="body2" color="textSecondary">{copied !== undefined && t(copied ? 'magicLink.copied' : 'magicLink.copyFailed')}</Typography>
      <FolderAssignMenu
        anchorEl={folderAt}
        open={folderAt !== null}
        currentFolder={folder || undefined}
        folders={[...folders]}
        onClose={() => setFolderAt(null)}
        onAssign={next => onFolder(next ?? '')}
      />
    </Box>
  );
}
