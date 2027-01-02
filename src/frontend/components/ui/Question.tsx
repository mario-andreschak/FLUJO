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
import NewEachTime from './NewEachTime';
import QuietButton from './QuietButton';

export interface QuestionProps {
  open: boolean;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** What the person fills in before the action, such as a name. */
  children?: React.ReactNode;
  actionLabel: React.ReactNode;
  safeLabel: React.ReactNode;
  /** A second way to answer, beside the action. */
  other?: { label: React.ReactNode; onClick: () => void };
  /** Something is still missing for the action. */
  isActionOff?: boolean;
  /** Also over what covers every page, such as the end of a sign-in. */
  isOnTopOfAll?: boolean;
  /** The action was chosen and goes on. Closing the question does not stop it. */
  isUnderWay?: boolean;
  onAction: () => void;
  onClose: () => void;
}

export default function Question({
  open,
  title,
  description,
  children,
  actionLabel,
  safeLabel,
  other,
  isActionOff = false,
  isOnTopOfAll = false,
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
      sx={isOnTopOfAll ? { zIndex: ({ zIndex }) => zIndex.tooltip + 1 } : undefined}
      aria-describedby={description ? descriptionId : undefined}
    >
      <NewEachTime open={open}>
        <DialogTitle>{title}</DialogTitle>
        <DialogContent>
          {description && <Typography component="div" id={descriptionId}>{description}</Typography>}
          {children}
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }} disableSpacing>
          <QuietButton autoFocus={!children} onClick={onClose}>
            {safeLabel}
          </QuietButton>
          {other && <QuietButton onClick={other.onClick}>{other.label}</QuietButton>}
          <MainButton onClick={onAction} disabled={isActionOff} loading={isUnderWay}>{actionLabel}</MainButton>
        </DialogActions>
      </NewEachTime>
    </Dialog>
  );
}
