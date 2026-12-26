"use client";

import React from 'react';
import Needs from '@/frontend/access/Needs';
import AppViewSettings from './AppViewSettings';
import FolderAccessSettings from './FolderAccessSettings';
import ModelAccessSettings from './ModelAccessSettings';

export default function AccessSettings() {
  return (
    <>
      <Needs right="admin" isShown><FolderAccessSettings /></Needs>
      <AppViewSettings />
      <Needs right="admin" isShown><ModelAccessSettings /></Needs>
    </>
  );
}
