"use client";

import React, { useState } from 'react';
import {
  Box,
  Alert,
} from '@mui/material';
import { useStorage, type GlobalEnvChanges } from '@/frontend/contexts/StorageContext';
import EnvEditor, { type EnvChanges } from '../mcp/MCPEnvManager/EnvEditor';
import type { SavedValues } from '@/frontend/components/shared/values/valuesInRows';
import { ValuesChanged } from '@/frontend/services/sharedValues';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isRefusal, useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { useTimeout } from '@/frontend/hooks/timing';
import ValuesChangedQuestion, { type ValuesChoice } from './ValuesChangedQuestion';

const SUCCESS_MESSAGE_MS = 3000;

interface Asked {
  current: ValuesChanged['current'];
  answer: (choice: ValuesChoice) => void;
}

export default function GlobalEnvSettings() {
  const { globalEnvVars, setGlobalEnvVars } = useStorage();
  const { t, formatList } = useI18n();
  const wordsOf = useRefusalWords();
  const [message, setMessage] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [asked, setAsked] = useState<Asked>();
  useTimeout(() => setMessage(null), message?.type === 'success' ? SUCCESS_MESSAGE_MS : null, message);

  const ask = async (current: Asked['current']) => {
    const choice = await new Promise<ValuesChoice>(answer => setAsked({ current, answer }));
    setAsked(undefined);
    return choice;
  };

  /** Saves the changes, and asks whenever others changed the same values meanwhile. */
  const save = async (values: SavedValues, changes: GlobalEnvChanges): Promise<void> => {
    try {
      await setGlobalEnvVars(values, changes);
    } catch (error) {
      if (!(error instanceof ValuesChanged)) throw error;
      const { current } = error;
      const choice = await ask(current);
      if (choice === 'go-on-writing') throw error;
      if (choice === 'mine') return save(values, { ...changes, seen: { ...changes.seen, ...current } });
      const isLeft = (name: string) => Object.hasOwn(current, name);
      return save(
        Object.fromEntries(Object.entries(values).filter(([name]) => !isLeft(name))),
        { ...changes, removed: changes.removed?.filter(name => !isLeft(name)) },
      );
    }
  };

  const handleSave = async (values: SavedValues, changes: EnvChanges) => {
    const isChanged = ([name, { value, metadata }]: [string, SavedValues[string]]) => {
      const before = globalEnvVars[name];
      return name in changes.renames || value !== before?.value || metadata.isSecret !== before.metadata.isSecret;
    };
    setMessage(null);
    try {
      await save(Object.fromEntries(Object.entries(values).filter(isChanged)), changes);
      const keptNames = Object.values(changes.renames);
      setMessage(keptNames.length > 0
        ? { type: 'info', text: `${t('settings.globalEnv.success')} ${t('mcp.env.renameKept', { names: formatList(keptNames) })}` }
        : { type: 'success', text: t('settings.globalEnv.success') });
    } catch (error) {
      if (!(error instanceof ValuesChanged)) {
        setMessage({
          type: 'error',
          text: isRefusal(error) ? t('settings.save.refused', { reason: wordsOf(error) }) : t('settings.globalEnv.failed'),
        });
      }
      // The editor must know the save failed, so it keeps the rows as typed.
      throw error;
    }
  };

  return (
    <Box sx={{ width: '100%' }}>
      {message && (
        <Alert severity={message.type} sx={{ mb: 2 }}>
          {message.text}
        </Alert>
      )}
      {asked && <ValuesChangedQuestion current={asked.current} onChoice={asked.answer} />}

      <EnvEditor 
        serverName={t('settings.globalEnv.names')}
        initialEnv={globalEnvVars} 
        canRename
        onSave={handleSave}
      />
    </Box>
  );
}
