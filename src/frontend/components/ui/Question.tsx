"use client";

import React, { useId } from 'react';
import {
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@mui/material';
import MainButton from './MainButton';
import QuietButton from './QuietButton';

export interface QuestionProps {
  open: boolean;
  title: React.ReactNode;
  description: React.ReactNode;
  actionLabel: React.ReactNode;
  safeLabel: React.ReactNode;
  /** The action was chosen and goes on. Closing the question does not stop it. */
  isUnderWay?: boolean;
  onAction: () => void;
  onClose: () => void;
}

export default function Question({
  open,
  title,
  description,
  actionLabel,
  safeLabel,
  isUnderWay = false,
  onAction,
  onClose,
}: QuestionProps) {
  const descriptionId = useId();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="xs"
      fullWidth
      aria-describedby={descriptionId}
    >
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Typography id={descriptionId}>{description}</Typography>
      </DialogContent>
      <DialogActions>
        <QuietButton autoFocus onClick={onClose}>
          {safeLabel}
        </QuietButton>
        <MainButton onClick={onAction} loading={isUnderWay}>{actionLabel}</MainButton>
      </DialogActions>
    </Dialog>
  );
}
