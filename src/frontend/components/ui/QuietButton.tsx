"use client";

import React, { type AnchorHTMLAttributes } from 'react';
import Link from 'next/link';
import { Button, type ButtonProps } from '@mui/material';

export type QuietButtonProps = Omit<ButtonProps, 'variant' | 'color'> & Pick<AnchorHTMLAttributes<HTMLAnchorElement>, 'target' | 'rel'>;

export default function QuietButton(props: QuietButtonProps) {
  return <Button LinkComponent={Link} {...props} variant="text" />;
}
