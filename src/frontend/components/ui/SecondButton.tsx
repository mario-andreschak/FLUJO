"use client";

import type { AnchorHTMLAttributes } from 'react';
import Link from 'next/link';
import { Button, type ButtonProps } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';

export type SecondButtonProps = Omit<ButtonProps, 'variant' | 'color'> & Pick<AnchorHTMLAttributes<HTMLAnchorElement>, 'target' | 'rel'>;

/** The outlined second action beside the one main action. */
export default function SecondButton({ disabled, ...props }: SecondButtonProps) {
  const isLookOnly = useIsLookOnly();
  return <Button LinkComponent={Link} {...props} disabled={disabled || (isLookOnly && !props.href)} variant="outlined" color="inherit" />;
}
