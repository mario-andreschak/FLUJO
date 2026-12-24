"use client";

import React, { type AnchorHTMLAttributes } from 'react';
import Link from 'next/link';
import { Button, type ButtonProps } from '@mui/material';

export type MainButtonProps = Omit<ButtonProps, 'variant' | 'color'> & Pick<AnchorHTMLAttributes<HTMLAnchorElement>, 'target' | 'rel'>;

export default function MainButton(props: MainButtonProps) {
  return <Button LinkComponent={Link} {...props} variant="contained" color="primary" />;
}
