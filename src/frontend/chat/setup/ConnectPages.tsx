'use client';

import { useState } from 'react';
import { Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { useMay } from '@/frontend/access/rights';
import ServerAddressField from '@/frontend/components/Settings/ServerAddressField';
import { ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { answererOfAi, type Answerer } from './answerers';
import { ChatGptSignIn } from './ChatGptSignIn';
import { ClaudeSignIn } from './ClaudeSignIn';
import { FromMachine } from './FromMachine';
import { KeyForm, services, type KeyServiceName } from './KeyForm';
import { useSetupServices } from './services';
import { ConnectFailed, GoogleSignIn, type SignInProps } from './SignInPages';
import { useDoing } from './useDoing';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

const signIns = { chatgpt: 'ChatGPT', claude: 'Claude', antigravity: 'Google Antigravity' } as const;

type SignIn = keyof typeof signIns;
export type Connection = SignIn | KeyServiceName | 'local' | 'machine';

const keysOf = <Key extends string>(names: Record<Key, string>) => Object.keys(names) as Key[];

export function useConnectionTitle(): (connection: Connection) => string {
  const { t } = useI18n();
  const names = { ...signIns, ...services, local: t('chat.connect.local'), machine: t('chat.connect.machine') };
  return connection => names[connection];
}

const keysAbout: Record<KeyServiceName, TranslationKey> = {
  anthropic: 'chat.connect.anthropicAbout',
  openai: 'chat.connect.openaiAbout',
  openrouter: 'chat.connect.manyAis',
  requesty: 'chat.connect.manyAis',
  gemini: 'chat.connect.geminiAbout',
  azure: 'chat.connect.azureAbout',
};

const signInAbout: Record<SignIn, TranslationKey> = {
  chatgpt: 'chat.connect.chatgptAbout',
  claude: 'chat.connect.claudeAbout',
  antigravity: 'chat.connect.antigravityAbout',
};

/** The sign-ins this person can use on the computer FLUJO runs on. Nothing until that is known. */
export function useSignIns(): readonly SignIn[] | undefined {
  const { value: computer, failure } = useReading('computer', useSetupServices().computer);
  const all = keysOf(signIns);
  if (!computer) return failure ? all : undefined;
  if (computer.maySignIn) return all;
  return all.filter(signIn => signIn === 'claude' && computer.mayUsePrograms);
}

function Group({ title, isTitleShown = true, connections, onOpen }: {
  title: string;
  isTitleShown?: boolean;
  connections: ReadonlyArray<readonly [Connection, TranslationKey]>;
  onOpen: (connection: Connection) => void;
}) {
  const { t } = useI18n();
  const titleOf = useConnectionTitle();
  if (!connections.length) return null;
  return (
    <section aria-label={title} className={styles.group}>
      {isTitleShown && <Typography component="h3" variant="body2" color="textSecondary" className={styles.groupTitle}>{title}</Typography>}
      {connections.map(([connection, about]) => (
        <ItemRow
          key={connection}
          primary={titleOf(connection)}
          secondary={t(about)}
          trailing={<ChevronRightRounded fontSize="small" />}
          onSelect={() => onOpen(connection)}
        />
      ))}
    </section>
  );
}

/** The services one gets a key from. */
export function KeysMenu({ isTitleShown, onOpen }: { isTitleShown?: boolean; onOpen: (connection: Connection) => void }) {
  const { t } = useI18n();
  return (
    <Group
      title={t('chat.connect.withKey')}
      isTitleShown={isTitleShown}
      connections={keysOf(services).map(service => [service, keysAbout[service]] as const)}
      onOpen={onOpen}
    />
  );
}

/** Every way to connect an AI: with a sign-in, with a key, one that runs on this computer, or one of another machine. */
export function ConnectMenu({ onOpen, onOtherWay }: {
  onOpen: (connection: Connection) => void;
  /** Another provider or address, where the page has a place for it. Otherwise the AI models page opens. */
  onOtherWay?: () => void;
}) {
  const { t } = useI18n();
  const mine = useSignIns() ?? keysOf(signIns);
  const mayUseComputer = useMay('host');
  const mayOpenMachines = useMay('installation');
  return (
    <div className={styles.chooser}>
      <Group title={t('chat.connect.withSignIn')} connections={mine.map(signIn => [signIn, signInAbout[signIn]] as const)} onOpen={onOpen} />
      <KeysMenu onOpen={onOpen} />
      {mayUseComputer && <Group title={t('chat.connect.runsHere')} connections={[['local', 'chat.connect.localAbout']]} onOpen={onOpen} />}
      {mayOpenMachines && <Group title={t('chat.a2a.fleetSection')} connections={[['machine', 'chat.connect.machineAbout']]} onOpen={onOpen} />}
      <QuietButton {...(onOtherWay ? { onClick: onOtherWay } : { href: '/models?add=manual' })}>{t('chat.connect.otherWays')}</QuietButton>
    </div>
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

export function ConnectPage({ connection, isAgain, onOpen, onConnected }: SignInProps & {
  connection: Connection;
  /** Opens another way over this one, where the sheet has pages. */
  onOpen?: (connection: Connection) => void;
}) {
  switch (connection) {
    case 'claude': return <ClaudeSignIn isAgain={isAgain} onWithKey={onOpen && (() => onOpen('anthropic'))} onConnected={onConnected} />;
    case 'chatgpt': return <ChatGptSignIn isAgain={isAgain} onConnected={onConnected} />;
    case 'antigravity': return <GoogleSignIn onConnected={onConnected} />;
    case 'local': return <LocalAis onConnected={onConnected} />;
    case 'machine': return <FromMachine onConnected={onConnected} />;
    default: return <KeyForm service={connection} onConnected={onConnected} />;
  }
}
