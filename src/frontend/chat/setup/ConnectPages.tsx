'use client';

import { Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { useMay } from '@/frontend/access/rights';
import { ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { ChatGptSignIn } from './ChatGptSignIn';
import { ClaudeSignIn } from './ClaudeSignIn';
import { FreeStart } from './FreeStart';
import { FromMachine } from './FromMachine';
import { KeyForm, services, type KeyServiceName } from './KeyForm';
import { LocalAis } from './LocalAis';
import { useSetupServices } from './services';
import { GoogleSignIn, type SignInProps } from './SignInPages';
import type { SetupComputer } from './connecting';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

const signIns = { chatgpt: 'ChatGPT', claude: 'Claude', antigravity: 'Google Antigravity' } as const;

type SignIn = keyof typeof signIns;
export type Connection = SignIn | KeyServiceName | 'free' | 'local' | 'machine';

const keysOf = <Key extends string>(names: Record<Key, string>) => Object.keys(names) as Key[];

export function useConnectionTitle(): (connection: Connection) => string {
  const { t } = useI18n();
  const names = { ...signIns, ...services, free: t('chat.connect.free'), local: t('chat.connect.local'), machine: t('chat.connect.machine') };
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
export function signInsOn({ value: computer, failure }: Pick<Reading<SetupComputer>, 'value' | 'failure'>): readonly SignIn[] | undefined {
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
      connections={[['free', 'chat.connect.freeAbout'], ...keysOf(services).map(service => [service, keysAbout[service]] as const)]}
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
  const mine = signInsOn(useReading('computer', useSetupServices().computer)) ?? keysOf(signIns);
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

export function ConnectPage({ connection, isAgain, onOpen, onConnected }: SignInProps & {
  connection: Connection;
  /** Opens another way over this one, where the sheet has pages. */
  onOpen?: (connection: Connection) => void;
}) {
  const mayUseComputer = useMay('host');
  switch (connection) {
    case 'claude': return <ClaudeSignIn isAgain={isAgain} onWithKey={onOpen && (() => onOpen('anthropic'))} onConnected={onConnected} />;
    case 'chatgpt': return <ChatGptSignIn isAgain={isAgain} onConnected={onConnected} />;
    case 'antigravity': return <GoogleSignIn onConnected={onConnected} />;
    case 'free': return <FreeStart onLocal={onOpen && mayUseComputer ? () => onOpen('local') : undefined} onConnected={onConnected} />;
    case 'local': return <LocalAis onOpenFree={onOpen && (() => onOpen('free'))} onConnected={onConnected} />;
    case 'machine': return <FromMachine onConnected={onConnected} />;
    default: return <KeyForm service={connection} onConnected={onConnected} />;
  }
}
