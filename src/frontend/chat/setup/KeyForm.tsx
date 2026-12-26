'use client';

import { useState } from 'react';
import { FormControlLabel, Link, Switch } from '@mui/material';
import type { GuidedConnectionKind } from '@/frontend/components/models/connectionWizardCatalog';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { answererOfAi, type Answerer } from './answerers';
import { useSetupServices } from './services';
import { ConnectFailed } from './SignInPages';
import { useDoing } from './useDoing';
import styles from './Setup.module.css';

interface KeyConnection {
  kind: GuidedConnectionKind;
  /** Where this service also has AIs that cost nothing. */
  free?: GuidedConnectionKind;
  keys: string;
  label: TranslationKey;
}

export const services = {
  anthropic: 'Claude', openai: 'OpenAI', openrouter: 'OpenRouter', requesty: 'Requesty', gemini: 'Google Gemini', azure: 'Azure OpenAI',
} as const;
export type KeyServiceName = keyof typeof services;

const keyConnections: Record<KeyServiceName, KeyConnection> = {
  anthropic: { kind: 'anthropic', keys: 'https://platform.claude.com/settings/keys', label: 'chat.connect.anthropicKey' },
  openai: { kind: 'openai', keys: 'https://platform.openai.com/api-keys', label: 'chat.connect.openaiKey' },
  openrouter: {
    kind: 'openrouter-paid', free: 'openrouter-free',
    keys: 'https://openrouter.ai/settings/keys', label: 'models.wizard.openrouterKey',
  },
  requesty: {
    kind: 'requesty-paid', free: 'requesty-free',
    keys: 'https://app.requesty.ai/api-keys', label: 'models.wizard.requestyKey',
  },
  gemini: { kind: 'gemini-native', keys: 'https://aistudio.google.com/app/apikey', label: 'models.wizard.gemini.key' },
  azure: { kind: 'azure', keys: 'https://ai.azure.com/', label: 'models.wizard.azure.key' },
};

const isHttps = (address: string) => URL.canParse(address) && new URL(address).protocol === 'https:';

export function KeyForm({ service, isFree = false, onConnected }: {
  service: KeyServiceName;
  /** Leads step by step to the AIs that cost nothing. */
  isFree?: boolean;
  onConnected: (answerer: Answerer) => void;
}) {
  const { t } = useI18n();
  const { connectWithKey } = useSetupServices();
  const { kind, free, keys, label } = keyConnections[service];
  const [apiKey, setApiKey] = useState('');
  const [onlyFree, setOnlyFree] = useState(isFree);
  const [azureEndpoint, setAzureEndpoint] = useState('');
  const [azureDeployment, setAzureDeployment] = useState('');
  const [isAsked, setIsAsked] = useState(false);
  const [refusedKey, setRefusedKey] = useState<string>();
  const connecting = useDoing();
  const isAzure = service === 'azure';
  const key = apiKey.trim();
  const missing = {
    key: !key,
    endpoint: isAzure && !isHttps(azureEndpoint.trim()),
    deployment: isAzure && !azureDeployment.trim(),
  };
  const wrongKey = () => {
    if (isAsked && missing.key) return t('chat.connect.missing');
    return key && key === refusedKey ? t('chat.connect.keyRefused', { name: new URL(keys).hostname }) : undefined;
  };

  return (
    <form
      noValidate
      className={styles.sheet}
      onSubmit={event => {
        event.preventDefault();
        setIsAsked(true);
        if (Object.values(missing).some(Boolean)) return;
        const values = { apiKey: key, ...(isAzure ? { azureEndpoint, azureDeployment } : {}) };
        void connecting.run(() => connectWithKey(onlyFree && free ? free : kind, values), ai => {
          if (ai) onConnected(answererOfAi(ai));
          else setRefusedKey(key);
        });
      }}
    >
      {isFree ? (
        <ol className={styles.steps}>
          <li>
            <span>{t('chat.connect.free.account')}</span>
            <QuietButton className={styles.wayButton} href={keys} target="_blank" rel="noreferrer">{t('chat.connect.free.openPage')}</QuietButton>
          </li>
          <li>{t('chat.connect.free.makeKey')}</li>
          <li>{t('chat.connect.free.paste')}</li>
        </ol>
      ) : <Link href={keys} target="_blank" rel="noreferrer">{t('chat.connect.getKey', { name: new URL(keys).hostname })}</Link>}
      {isAzure && (
        <>
          <Field
            label={t('models.wizard.azure.endpoint')}
            help={t('models.wizard.azure.endpointHelp')}
            error={isAsked && missing.endpoint ? t('models.wizard.azure.endpointInvalid') : undefined}
            value={azureEndpoint}
            onChange={event => setAzureEndpoint(event.target.value)}
          />
          <Field
            label={t('models.wizard.azure.deployment')}
            help={t('models.wizard.azure.deploymentHelp')}
            error={isAsked && missing.deployment ? t('chat.connect.missing') : undefined}
            value={azureDeployment}
            onChange={event => setAzureDeployment(event.target.value)}
          />
        </>
      )}
      <Field
        type="password"
        autoComplete="off"
        label={t(label)}
        help={t('chat.connect.keyStays')}
        error={wrongKey()}
        value={apiKey}
        onChange={event => setApiKey(event.target.value)}
      />
      {free && !isFree && (
        <FormControlLabel
          control={<Switch checked={onlyFree} onChange={(_, isOn) => setOnlyFree(isOn)} />}
          label={t('chat.connect.onlyFree')}
        />
      )}
      <ConnectFailed reason={connecting.failed} />
      <div className={styles.actions}>
        <MainButton type="submit" loading={connecting.isBusy}>{t('chat.connect.connect')}</MainButton>
      </div>
    </form>
  );
}
