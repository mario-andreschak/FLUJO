"use client";

import React from 'react';
import { Button, type ButtonProps } from '@mui/material';

export type QuietButtonProps = Omit<ButtonProps, 'variant'>;

export default function QuietButton(props: QuietButtonProps) {
  return <Button {...props} variant="text" />;
}
