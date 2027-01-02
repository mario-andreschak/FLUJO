"use client";

import React, { useState } from 'react';
import {
  Menu,
  MenuItem,
  ListItemText,
  Divider,
  type PopoverProps,
} from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import FolderName from './FolderName';

export interface FolderAssignMenuProps {
  anchorEl: PopoverProps['anchorEl'];
  open: boolean;
  /** The item's current folder, if any. */
  currentFolder?: string;
  /** Existing folders on this surface, to reuse. */
  folders: string[];
  onClose: () => void;
  /** Assign to a folder, or pass `undefined` to remove the item from its folder. */
  onAssign: (folder: string | undefined) => void;
}

/**
 * A small "Move to folder…" menu shared by the Models / MCP / Flow card actions
 * (#71). Lists existing folders, offers a "New folder…" prompt, and a "Remove
 * from folder" action. Self-contained: it owns the new-folder dialog state.
 */
const FolderAssignMenu = ({
  anchorEl,
  open,
  currentFolder,
  folders,
  onClose,
  onAssign,
}: FolderAssignMenuProps) => {
  const { t } = useI18n();
  const [isNaming, setIsNaming] = useState(false);

  const handleAssign = (folder: string | undefined) => {
    onAssign(folder);
    onClose();
  };

  return (
    <>
      <Menu
        anchorEl={anchorEl}
        open={open}
        onClose={onClose}
        // Menu is portalled, but React events still bubble through the card that
        // rendered it. Keep folder actions from also activating that card.
        onClick={(event) => event.stopPropagation()}
      >
        {folders.length > 0 && folders.map((folder) => (
          <MenuItem key={folder} onClick={() => handleAssign(folder)} selected={folder === currentFolder}>
            <ListItemText primary={folder} />
          </MenuItem>
        ))}
        {folders.length > 0 && <Divider />}
        <MenuItem onClick={() => setIsNaming(true)}>
          <ListItemText primary={t('folderAssign.newAction')} />
        </MenuItem>
        {currentFolder && (
          <MenuItem onClick={() => handleAssign(undefined)}>
            <ListItemText primary={t('folderAssign.remove')} />
          </MenuItem>
        )}
      </Menu>

      {isNaming && <FolderName onName={handleAssign} onClose={() => setIsNaming(false)} />}
    </>
  );
};

export default FolderAssignMenu;
