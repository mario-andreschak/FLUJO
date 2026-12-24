'use client';

import { useState } from 'react';
import { v4 as uuid } from 'uuid';
import { Alert, Typography } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import { Failed } from './Failed';
import { useSetupServices, type AgentChoice } from './services';
import { useDoing } from './useDoing';
import styles from './Setup.module.css';

/** Makes an agent of this setup. The chat goes on as it is. */
export function SaveAsAgent({ setup }: { setup: ChatSetup }) {
  const { t } = useI18n();
  const { saveAsAgent } = useSetupServices();
  const [name, setName] = useState('');
  const [isAsked, setIsAsked] = useState(false);
  const [creationId, setCreationId] = useState(() => uuid());
  const [saved, setSaved] = useState<AgentChoice>();
  const saving = useDoing();
  return (
    <form
      className={styles.sheet}
      onSubmit={event => {
        event.preventDefault();
        setIsAsked(!name.trim());
        if (!name.trim() || saving.isBusy) return;
        void saving.run(() => saveAsAgent(creationId, name.trim(), setup), agent => {
          setSaved(agent);
          setName('');
          setCreationId(uuid());
        });
      }}
    >
      <Typography color="textSecondary">{t('chat.setup.saveAsAgentAbout')}</Typography>
      <Field
        label={t('chat.setup.agentName')}
        error={isAsked && !name.trim() ? t('chat.connect.missing') : undefined}
        value={name}
        onChange={event => setName(event.target.value)}
        slotProps={{ htmlInput: { maxLength: 160 } }}
      />
      <Failed reason={saving.failed}>{t('chat.setup.agentNotSaved')}</Failed>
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
