'use client';

import { useState } from 'react';
import { Box, Typography } from '@mui/material';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { MoreMenu } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { magicLinkUrl } from '@/frontend/utils/magicLink';
import { agentPageAddress } from '../useAgentsAddress';
import type { AgentItem } from './agentItems';

const COPIED_MS = 4_000;

export interface AgentActions {
  star: () => void;
  setFolder: (folder: string | undefined) => void;
  duplicate: () => void;
  remove: () => void;
}

/** Everything a person can do with one agent besides chatting and changing it. */
export default function AgentMenu({ item, folders, actions }: { item: AgentItem; folders: string[]; actions: AgentActions }) {
  const { t } = useI18n();
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const [folderAt, setFolderAt] = useState<HTMLElement | null>(null);
  const [copied, setCopied] = useState<boolean>();
  useTimeout(() => setCopied(undefined), copied === undefined ? null : COPIED_MS);

  return (
    <Box ref={setPlace} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
      <MoreMenu
        label={t('ui.list.moreFor', { name: item.name })}
        items={[
          { key: 'star', label: t(item.isStarred ? 'ui.list.unstar' : 'ui.list.star'), onSelect: actions.star },
          { key: 'folder', label: t('ui.list.folder'), onSelect: () => setFolderAt(place) },
          { key: 'duplicate', label: t('ui.list.duplicate'), onSelect: actions.duplicate },
          { key: 'share', label: t('agents.share'), href: agentPageAddress(item.id, { tab: 'share' }) },
          { key: 'link', label: t('magicLink.copy'), onSelect: () => void copyText(magicLinkUrl({ kind: 'flow', id: item.id })).then(setCopied), onlyLooks: true },
          { key: 'delete', label: t('ui.list.delete'), onSelect: actions.remove },
        ]}
      />
      <Typography role="status" variant="body2" color="textSecondary">
        {copied !== undefined && t(copied ? 'magicLink.copied' : 'magicLink.copyFailed')}
      </Typography>
      <FolderAssignMenu
        anchorEl={folderAt}
        open={folderAt !== null}
        currentFolder={item.folder || undefined}
        folders={folders}
        onClose={() => setFolderAt(null)}
        onAssign={actions.setFolder}
      />
    </Box>
  );
}
