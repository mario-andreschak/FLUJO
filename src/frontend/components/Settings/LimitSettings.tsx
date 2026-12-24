"use client";

import React from 'react';
import EarlierValuesSettings from './EarlierValuesSettings';
import ToolResultLimitSettings from './ToolResultLimitSettings';

export default function LimitSettings() {
  return (
    <>
      <ToolResultLimitSettings />
      <EarlierValuesSettings />
    </>
  );
}
