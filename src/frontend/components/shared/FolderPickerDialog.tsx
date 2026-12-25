"use client";

import { Dialog, DialogContent } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import DialogHeaderActions from './DialogHeaderActions';
import FolderPicker, { type FolderPickerProps } from './FolderPicker';

export interface FolderPickerDialogProps extends FolderPickerProps {
  open: boolean;
  title?: string;
}

/** The folder picker in a dialog of its own. */
export default function FolderPickerDialog({ open, title, ...picker }: FolderPickerDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onClose={picker.onClose} maxWidth="sm" fullWidth>
      <DialogHeaderActions title={title ?? t('folderPicker.title')} onClose={picker.onClose} />
      <DialogContent dividers><FolderPicker {...picker} /></DialogContent>
    </Dialog>
  );
}
