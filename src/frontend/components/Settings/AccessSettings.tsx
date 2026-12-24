"use client";

import React from 'react';
import AppViewSettings from './AppViewSettings';
import FolderAccessSettings from './FolderAccessSettings';
import ModelAccessSettings from './ModelAccessSettings';

export default function AccessSettings() {
  return (
    <>
      <FolderAccessSettings />
      <AppViewSettings />
      <ModelAccessSettings />
    </>
  );
}
