"use client";

import React from 'react';
import type { ModalProps } from '@mui/material';
import { useOnTop } from '@/frontend/hooks/useOnTop';

type Closes = Pick<ModalProps, 'open' | 'onClose'>;

interface ModalRootProps extends React.HTMLAttributes<HTMLDivElement> {
  closes: Closes;
  ref?: React.Ref<HTMLDivElement>;
}

/** The outermost element of every menu, choice, question and sheet of MUI. The theme puts it there, so Back does for all of them what Escape does. */
export function ModalRoot({ closes: { open, onClose }, ...rest }: ModalRootProps) {
  useOnTop(open && onClose !== undefined, () => onClose?.({}, 'escapeKeyDown'));
  return <div {...rest} />;
}

/** Windows and sheets give the page back the moment they close. At the end of the animation would be never for one that closes before it was drawn. */
export const windowDefaults = { closeAfterTransition: false };

export const modalDefaults = {
  component: ModalRoot,
  slotProps: { root: ({ open, onClose }: Closes) => ({ closes: { open, onClose } }) },
};
