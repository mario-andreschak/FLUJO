"use client";

import React, { useState } from 'react';
import {
  Box,
  Alert,
} from '@mui/material';
import { useStorage } from '@/frontend/contexts/StorageContext';
import EnvEditor, { type EnvChanges } from '../mcp/MCPEnvManager/EnvEditor';
import WaitingValues from '@/frontend/components/shared/values/WaitingValues';
import { MASKED_STRING } from '@/shared/types/constants';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isRefusal, useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { useTimeout } from '@/frontend/hooks/timing';

const SUCCESS_MESSAGE_MS = 3000;

export default function GlobalEnvSettings() {
  const { globalEnvVars, setGlobalEnvVars } = useStorage();
  const { t, formatList } = useI18n();
  const wordsOf = useRefusalWords();
  const [message, setMessage] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);
  useTimeout(() => setMessage(null), message?.type === 'success' ? SUCCESS_MESSAGE_MS : null, message);

  const handleSave = async (vars: Record<string, { value: string, metadata: { isSecret: boolean } } | string>, changes: EnvChanges = { removed: [], renames: {} }) => {
    try {
      // An unchanged secret only comes back masked: leave it out, unless it was renamed and the
      // server has to move its stored value to the new name.
      const filteredVars = Object.fromEntries(
        Object.entries(vars).filter(([key, value]) => {
          return key in changes.renames || typeof value === 'string' || !value.metadata.isSecret || value.value !== MASKED_STRING;
        })
      );

      await setGlobalEnvVars(filteredVars, changes);
      const keptNames = Object.values(changes.renames);
      setMessage(keptNames.length > 0
        ? { type: 'info', text: `${t('settings.globalEnv.success')} ${t('mcp.env.renameKept', { names: formatList(keptNames) })}` }
        : { type: 'success', text: t('settings.globalEnv.success') });
    } catch (error) {
      setMessage({
        type: 'error',
        text: isRefusal(error) ? t('settings.save.refused', { reason: wordsOf(error) }) : t('settings.globalEnv.failed'),
      });
      // The editor must know the save failed, so it keeps the rows as typed.
      throw error;
    }
  };

  return (
    <Box sx={{ width: '100%' }}>
      <WaitingValues showsRefused />
      {message && (
        <Alert severity={message.type} sx={{ mb: 2 }}>
          {message.text}
        </Alert>
      )}

      <EnvEditor 
        serverName={t('settings.globalEnv.names')}
        initialEnv={globalEnvVars} 
        canRename
        onSave={handleSave}
      />
    </Box>
  );
}
