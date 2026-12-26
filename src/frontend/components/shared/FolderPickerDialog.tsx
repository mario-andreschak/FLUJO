"use client";

import { Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import FolderPicker, { type FolderPickerProps } from './FolderPicker';

export interface FolderPickerDialogProps extends FolderPickerProps {
  open: boolean;
  title?: string;
}

/** The folder picker in a sheet of its own. */
export default function FolderPickerDialog({ open, title, ...picker }: FolderPickerDialogProps) {
  const { t } = useI18n();
  return (
    <Sheet open={open} title={title ?? t('folderPicker.title')} onClose={picker.onClose}>
      <FolderPicker {...picker} />
    </Sheet>
  );
}
