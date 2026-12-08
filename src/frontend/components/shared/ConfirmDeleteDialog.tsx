"use client";

import React from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';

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
  return (
    <Dialog open={name !== null} onClose={onCancel} maxWidth="xs" fullWidth aria-labelledby="confirm-delete-title">
      <DialogTitle id="confirm-delete-title">{t('common.deleteConfirm.title', { name: name ?? '' })}</DialogTitle>
      <DialogContent>
        <DialogContentText>{t('common.deleteConfirm.body')}</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} autoFocus>{t('common.cancel')}</Button>
        <Button color="error" variant="contained" onClick={onConfirm}>{confirmLabel}</Button>
      </DialogActions>
    </Dialog>
  );
}
