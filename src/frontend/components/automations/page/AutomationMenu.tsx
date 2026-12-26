'use client';

import { useRef, useState } from 'react';
import { Box } from '@mui/material';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { MoreMenu } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkUrl } from '@/frontend/utils/magicLink';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { AutomationChanges } from './useAutomations';

export interface AutomationMenuProps {
  execution: PlannedExecution;
  folders: string[];
  onChange: (changes: AutomationChanges) => void;
  onDuplicate: () => void;
  onShowOnMap: () => void;
  onDelete: () => void;
}

/** What is left to do with one automation besides running, changing and switching it. */
export default function AutomationMenu({ execution, folders, onChange, onDuplicate, onShowOnMap, onDelete }: AutomationMenuProps) {
  const { t } = useI18n();
  const place = useRef<HTMLSpanElement>(null);
  const [folderAt, setFolderAt] = useState<HTMLElement | null>(null);
  return (
    <Box component="span" ref={place}>
      <MoreMenu
        label={t('ui.list.moreFor', { name: execution.name })}
        items={[
          { key: 'star', label: t(execution.favorite ? 'ui.list.unstar' : 'ui.list.star'), onSelect: () => onChange({ favorite: !execution.favorite }) },
          { key: 'folder', label: t('ui.list.folder'), onSelect: () => setFolderAt(place.current) },
          { key: 'duplicate', label: t('ui.list.duplicate'), onSelect: onDuplicate },
          { key: 'map', label: t('automations.page.showOnMap'), onSelect: onShowOnMap, onlyLooks: true },
          { key: 'link', label: t('magicLink.copy'), onSelect: () => void copyText(magicLinkUrl({ kind: 'automation', id: execution.id })), onlyLooks: true },
          { key: 'delete', label: t('ui.list.delete'), onSelect: onDelete },
        ]}
      />
      <FolderAssignMenu
        anchorEl={folderAt}
        open={folderAt !== null}
        currentFolder={execution.folder}
        folders={folders}
        onClose={() => setFolderAt(null)}
        onAssign={folder => onChange({ folder: folder ?? '' })}
      />
    </Box>
  );
}
