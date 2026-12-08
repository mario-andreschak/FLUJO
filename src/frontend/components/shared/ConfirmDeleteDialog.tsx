"use client";

import React, { useId, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isRepeatClick } from '@/frontend/utils/repeatClick';

export interface ConfirmDeleteDialogProps {
  /** Name of the item to delete; `null` keeps the dialog closed. */
  name: string | null;
  /** The red button's label, the same words as the card's delete button (for example "Delete agent"). */
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * One question before anything is deleted for good (#1510). "Cancel" has the
 * focus, so Enter never deletes by accident.
 */
export default function ConfirmDeleteDialog({ name, confirmLabel, onCancel, onConfirm }: ConfirmDeleteDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  // Keep the last name while the dialog fades out, so the title never reads 'Delete “”?'.
  const [shownName, setShownName] = useState(name ?? '');
  if (name !== null && name !== shownName) setShownName(name);
  return (
    <Dialog open={name !== null} onClose={onCancel} maxWidth="xs" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{t('common.deleteConfirm.title', { name: shownName })}</DialogTitle>
      <DialogContent>
        <DialogContentText>{t('common.deleteConfirm.body')}</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} autoFocus>{t('common.cancel')}</Button>
        <Button color="error" variant="contained" onClick={(event) => { if (!isRepeatClick(event)) onConfirm(); }}>{confirmLabel}</Button>
      </DialogActions>
    </Dialog>
  );
}
