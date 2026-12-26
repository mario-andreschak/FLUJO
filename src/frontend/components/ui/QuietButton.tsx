"use client";

import React from 'react';
import Link from 'next/link';
import { Button, type ButtonProps } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';

export type QuietButtonProps = Omit<ButtonProps, 'variant' | 'color'> & {
  target?: string;
  rel?: string;
  /** It changes something, so it is not there for somebody who may only look. */
  changes?: boolean;
};

export default function QuietButton({ changes, ...props }: QuietButtonProps) {
  const isLookOnly = useIsLookOnly();
  return changes && isLookOnly ? null : <Button LinkComponent={props.target ? 'a' : Link} {...props} variant="text" />;
}
