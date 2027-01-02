"use client";

import React, { useState } from 'react';
import {
  Box,
  Alert,
} from '@mui/material';
import { useStorage, type GlobalEnvChanges } from '@/frontend/contexts/StorageContext';
import EnvEditor, { type EnvChanges } from '../mcp/MCPEnvManager/EnvEditor';
import type { SavedValues } from '@/frontend/components/shared/values/valuesInRows';
import WaitingValues from '@/frontend/components/shared/values/WaitingValues';
import { ValuesChanged } from '@/frontend/services/sharedValues';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { Reason } from '@/frontend/components/ui';
import { reasonOf } from '@/frontend/utils/request';
import ValuesChangedQuestion, { type ValuesChoice } from './ValuesChangedQuestion';

const SUCCESS_MESSAGE_MS = 3000;

interface Asked {
  current: ValuesChanged['current'];
  answer: (choice: ValuesChoice) => void;
}

export default function GlobalEnvSettings() {
  const { globalEnvVars, setGlobalEnvVars } = useStorage();
  const [isTyping, setIsTyping] = useState(false);
  const [values, setValues] = useState(globalEnvVars);
  // While somebody types, what others change waits for the save, which asks.
  if (!isTyping && values !== globalEnvVars) setValues(globalEnvVars);
  const { t, formatList } = useI18n();
  const [message, setMessage] = useState<{ type: 'success' | 'info' | 'error'; text: React.ReactNode } | null>(null);
  const [asked, setAsked] = useState<Asked>();
  useTimeout(() => setMessage(null), message?.type === 'success' ? SUCCESS_MESSAGE_MS : null, message);

  const ask = async (current: Asked['current']) => {
    const choice = await new Promise<ValuesChoice>(answer => setAsked({ current, answer }));
    setAsked(undefined);
    return choice;
  };

  /** Saves the changes, and asks whenever others changed the same values meanwhile. */
  const save = async (typed: SavedValues, changes: GlobalEnvChanges): Promise<Record<string, string>> => {
    try {
      await setGlobalEnvVars(typed, changes);
      return changes.renames ?? {};
    } catch (error) {
      if (!(error instanceof ValuesChanged)) throw error;
      const { current } = error;
      const choice = await ask(current);
      if (choice === 'go-on-writing') throw error;
      if (choice === 'mine') return save(typed, { ...changes, seen: { ...changes.seen, ...current } });
      const isLeft = (name: string) => Object.hasOwn(current, name);
      const renames = changes.renames
        ? Object.fromEntries(Object.entries(changes.renames).filter(([name, from]) => !isLeft(name) && !isLeft(from)))
        : undefined;
      return save(
        Object.fromEntries(Object.entries(typed).filter(([name]) => !isLeft(name) && !(changes.renames?.[name] && isLeft(changes.renames[name])))),
        { ...changes, removed: changes.removed?.filter(name => !isLeft(name)), ...(renames ? { renames } : {}) },
      );
    }
  };

  const handleSave = async (typed: SavedValues, changes: EnvChanges) => {
    const isChanged = ([name, { value, metadata }]: [string, SavedValues[string]]) => {
      const before = values[name];
      return name in changes.renames || value !== before?.value || metadata.isSecret !== before.metadata.isSecret;
    };
    setMessage(null);
    try {
      const savedRenames = await save(Object.fromEntries(Object.entries(typed).filter(isChanged)), { ...changes, seen: values });
      const keptNames = Object.values(savedRenames);
      setMessage(keptNames.length > 0
        ? { type: 'info', text: `${t('settings.globalEnv.success')} ${t('mcp.env.renameKept', { names: formatList(keptNames) })}` }
        : { type: 'success', text: t('settings.globalEnv.success') });
    } catch (error) {
      if (!(error instanceof ValuesChanged)) {
        setMessage({ type: 'error', text: <Reason says={t('settings.save.refused')}>{reasonOf(error)}</Reason> });
      }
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
      {asked && <ValuesChangedQuestion current={asked.current} onChoice={asked.answer} />}

      <EnvEditor 
        serverName={t('settings.globalEnv.names')}
        initialEnv={values}
        canRename
        onDraft={(rows) => setIsTyping(rows !== undefined)}
        onSave={handleSave}
      />
    </Box>
  );
}
