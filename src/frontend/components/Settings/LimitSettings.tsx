"use client";

import React from 'react';
import { EarlierReadingValues } from './EarlierValues';
import ToolResultLimitSettings from './ToolResultLimitSettings';

export default function LimitSettings() {
  return (
    <>
      <ToolResultLimitSettings />
      <EarlierReadingValues />
    </>
  );
}
