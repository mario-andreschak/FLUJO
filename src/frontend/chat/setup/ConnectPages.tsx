'use client';

import { useState } from 'react';
import { FormControlLabel, Link, Switch, Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import type { GuidedConnectionKind } from '@/frontend/components/models/connectionWizardCatalog';
import ServerAddressField from '@/frontend/components/Settings/ServerAddressField';
import { Field, ItemRow, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { answererOfAi, type Answerer } from './answerers';
import { FromMachine } from './FromMachine';
import { useSetupServices } from './services';
import { ChatGptSignIn, ClaudeSignIn, ConnectFailed, GoogleSignIn } from './SignInPages';
import { useDoing } from './useDoing';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

interface KeyConnection {
  kind: GuidedConnectionKind;
  /** Where this service also has AIs that cost nothing. */
  free?: GuidedConnectionKind;
  keys: string;
  label: TranslationKey;
}

const signIns = { claude: 'Claude', chatgpt: 'ChatGPT', antigravity: 'Google Antigravity' } as const;
const services = { openrouter: 'OpenRouter', requesty: 'Requesty', gemini: 'Google Gemini', azure: 'Azure OpenAI' } as const;

const keyConnections: Record<keyof typeof services, KeyConnection> = {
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

type SignIn = keyof typeof signIns;
type KeyService = keyof typeof services;
export type Connection = SignIn | KeyService | 'local' | 'machine';

const keysOf = <Key extends string>(names: Record<Key, string>) => Object.keys(names) as Key[];

export function useConnectionTitle(): (connection: Connection) => string {
  const { t } = useI18n();
  const names = { ...signIns, ...services, local: t('chat.connect.local'), machine: t('chat.connect.machine') };
  return connection => names[connection];
}

/** Every way to connect an AI: with a sign-in, with a key, one that runs on this computer, or one of another machine. */
export function ConnectMenu({ onOpen, onOtherWay }: {
  onOpen: (connection: Connection) => void;
  /** Another provider or address, where the page has a place for it. Otherwise the AI models page opens. */
  onOtherWay?: () => void;
}) {
  const { t } = useI18n();
  const titleOf = useConnectionTitle();
  const group = (title: string, connections: readonly Connection[], about: (connection: Connection) => string) => (
    <section aria-label={title} className={styles.group}>
      <Typography component="h3" variant="body2" color="textSecondary" className={styles.groupTitle}>{title}</Typography>
      {connections.map(connection => (
        <ItemRow
          key={connection}
          primary={titleOf(connection)}
          secondary={about(connection)}
          trailing={<ChevronRightRounded fontSize="small" />}
          onSelect={() => onOpen(connection)}
        />
      ))}
    </section>
  );
  const signInAbout: Record<SignIn, string> = {
    claude: t('chat.connect.claudeAbout'),
    chatgpt: t('chat.connect.chatgptAbout'),
    antigravity: t('chat.connect.antigravityAbout'),
  };
  const keyAbout: Record<KeyService, string> = {
    openrouter: t('chat.connect.manyAis'),
    requesty: t('chat.connect.manyAis'),
    gemini: t('chat.connect.geminiAbout'),
    azure: t('chat.connect.azureAbout'),
  };
  return (
    <div className={styles.chooser}>
      {group(t('chat.connect.withSignIn'), keysOf(signIns), connection => signInAbout[connection as SignIn])}
      {group(t('chat.connect.withKey'), keysOf(services), connection => keyAbout[connection as KeyService])}
      {group(t('chat.connect.runsHere'), ['local'], () => t('chat.connect.localAbout'))}
      {group(t('chat.a2a.fleetSection'), ['machine'], () => t('chat.connect.machineAbout'))}
      <QuietButton {...(onOtherWay ? { onClick: onOtherWay } : { href: '/models?add=manual' })}>{t('chat.connect.otherWays')}</QuietButton>
    </div>
  );
}

const isHttps = (address: string) => URL.canParse(address) && new URL(address).protocol === 'https:';

function KeyForm({ service, onConnected }: { service: KeyService; onConnected: (answerer: Answerer) => void }) {
  const { t } = useI18n();
  const { connectWithKey } = useSetupServices();
  const { kind, free, keys, label } = keyConnections[service];
  const [apiKey, setApiKey] = useState('');
  const [onlyFree, setOnlyFree] = useState(false);
  const [azureEndpoint, setAzureEndpoint] = useState('');
  const [azureDeployment, setAzureDeployment] = useState('');
  const [isAsked, setIsAsked] = useState(false);
  const connecting = useDoing();
  const isAzure = service === 'azure';
  const missing = {
    key: !apiKey.trim(),
    endpoint: isAzure && !isHttps(azureEndpoint.trim()),
    deployment: isAzure && !azureDeployment.trim(),
  };

  return (
    <form
      noValidate
      className={styles.sheet}
      onSubmit={event => {
        event.preventDefault();
        setIsAsked(true);
        if (Object.values(missing).some(Boolean)) return;
        const values = { apiKey: apiKey.trim(), ...(isAzure ? { azureEndpoint, azureDeployment } : {}) };
        void connecting.run(
          () => connectWithKey(onlyFree && free ? free : kind, values),
          ai => onConnected(answererOfAi(ai)),
        );
      }}
    >
      <Link href={keys} target="_blank" rel="noreferrer">{t('chat.connect.getKey', { name: new URL(keys).hostname })}</Link>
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
        error={isAsked && missing.key ? t('chat.connect.missing') : undefined}
        value={apiKey}
        onChange={event => setApiKey(event.target.value)}
      />
      {free && (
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

function LocalAis({ onConnected }: { onConnected: (answerer: Answerer) => void }) {
  const { t } = useI18n();
  const { localAis, connectLocal } = useSetupServices();
  const loaded = useReading('local', localAis);
  const [chosen, setChosen] = useState<string>();
  const connecting = useDoing();
  const use = (name: string) => {
    setChosen(name);
    void connecting.run(() => connectLocal(name), ai => onConnected(answererOfAi(ai)));
  };
  return (
    <div className={styles.chooser}>
      <Typography color="textSecondary">{t('chat.connect.localHelp')}</Typography>
      <Loaded from={loaded} failed={t('chat.connect.localNotLoaded')}>
        {({ isRunning, names }) => (
          <>
            {names.length ? (
              <ul className={styles.ways}>
                {names.map(name => (
                  <li key={name}>
                    <span><strong>{name}</strong></span>
                    <QuietButton
                      className={styles.wayButton}
                      loading={connecting.isBusy && name === chosen}
                      disabled={connecting.isBusy && name !== chosen}
                      aria-label={`${name}: ${t('chat.connect.use')}`}
                      onClick={() => use(name)}
                    >
                      {t('chat.connect.use')}
                    </QuietButton>
                  </li>
                ))}
              </ul>
            ) : <Typography>{t(isRunning ? 'chat.connect.noLocalFits' : 'chat.connect.localNotRunning')}</Typography>}
            <QuietButton onClick={loaded.readAgain}>
              {t(loaded.isReadingAgain ? 'common.loading' : 'chat.connect.lookAgain')}
            </QuietButton>
          </>
        )}
      </Loaded>
      <ServerAddressField
        name="FLUJO_OLLAMA_URL"
        label={t('models.wizard.ollamaAddress')}
        help={t('models.wizard.ollamaAddressHelp')}
        placeholder="http://localhost:11434"
        onSaved={loaded.readAgain}
      />
      <ConnectFailed reason={connecting.failed} />
    </div>
  );
}

export function ConnectPage({ connection, onConnected }: {
  connection: Connection;
  onConnected: (answerer: Answerer) => void;
}) {
  switch (connection) {
    case 'claude': return <ClaudeSignIn onConnected={onConnected} />;
    case 'chatgpt': return <ChatGptSignIn onConnected={onConnected} />;
    case 'antigravity': return <GoogleSignIn onConnected={onConnected} />;
    case 'local': return <LocalAis onConnected={onConnected} />;
    case 'machine': return <FromMachine onConnected={onConnected} />;
    default: return <KeyForm service={connection} onConnected={onConnected} />;
  }
}
