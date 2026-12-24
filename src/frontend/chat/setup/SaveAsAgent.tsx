'use client';

import { useState } from 'react';
import { Alert, Typography } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import { useSetupServices, type AgentChoice } from './services';
import { useDoing } from './useSetup';
import styles from './Setup.module.css';

/** Makes an agent of this setup. The chat goes on as it is. */
export function SaveAsAgent({ setup }: { setup: ChatSetup }) {
  const { t } = useI18n();
  const { saveAsAgent } = useSetupServices();
  const [name, setName] = useState('');
  const [saved, setSaved] = useState<AgentChoice>();
  const saving = useDoing();
  return (
    <form
      className={styles.sheet}
      onSubmit={event => {
        event.preventDefault();
        if (!name.trim() || saving.isBusy) return;
        void saving.run(async () => {
          setSaved(await saveAsAgent(name.trim(), setup));
          setName('');
        });
      }}
    >
      <Typography color="textSecondary">{t('chat.setup.saveAsAgentAbout')}</Typography>
      <Field
        label={t('chat.setup.agentName')}
        value={name}
        onChange={event => setName(event.target.value)}
        slotProps={{ htmlInput: { maxLength: 160 } }}
      />
      {saving.failed !== undefined && <Alert severity="error">{t('chat.setup.agentNotSaved')}</Alert>}
      {saved && (
        <Alert
          severity="success"
          action={<QuietButton href={`/flows?flow=${encodeURIComponent(saved.id)}`}>{t('chat.setup.openAgent')}</QuietButton>}
        >
          {t('chat.setup.agentSaved', { name: saved.name })}
        </Alert>
      )}
      <div className={styles.actions}>
        <MainButton type="submit" loading={saving.isBusy}>{t('chat.setup.saveAsAgent')}</MainButton>
      </div>
    </form>
  );
}
