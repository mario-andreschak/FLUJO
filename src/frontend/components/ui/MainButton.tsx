"use client";

import React, { createContext, useContext, type AnchorHTMLAttributes } from 'react';
import Link from 'next/link';
import { Button, type ButtonProps } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';

export type MainButtonProps = Omit<ButtonProps, 'variant' | 'color'> & Pick<AnchorHTMLAttributes<HTMLAnchorElement>, 'target' | 'rel'>;

/** A page has one main button. What stands beside it can be the main thing of another page, and is quiet here. */
export const MainThingIsElsewhere = createContext(false);

export default function MainButton({ disabled, ...props }: MainButtonProps) {
  const isLookOnly = useIsLookOnly();
  const isQuiet = useContext(MainThingIsElsewhere);
  return <Button LinkComponent={Link} {...props} disabled={disabled || (isLookOnly && !props.href)} variant={isQuiet ? 'text' : 'contained'} color="primary" />;
}
