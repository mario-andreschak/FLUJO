"use client";

import React from 'react';
import { Button, type ButtonProps } from '@mui/material';

export type MainButtonProps = Omit<ButtonProps, 'variant' | 'color'>;

export default function MainButton(props: MainButtonProps) {
  return <Button {...props} variant="contained" color="primary" />;
}
