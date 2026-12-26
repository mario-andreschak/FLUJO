'use client';

import { useEffect, useRef } from 'react';
import { Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { LocalAiCapability } from '@/shared/types/model/localAis';
import type { DetectedSubscription } from '@/shared/types/model/subscriptions';
import type { Answerer } from './answerers';
import { signInsOn, useConnectionTitle, type Connection } from './connections';
import type { ConnectPlace } from './ConnectSheet';
import { canBeUsed, FoundHere, programs } from './FoundHere';
import { LocalRows, PassedOnRows } from './LocalRows';
import { useSetupServices } from './services';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

interface Way {
  at: Connection | 'keys';
  about: TranslationKey;
  action: TranslationKey;
}

const claude: Way = { at: 'claude', about: 'chat.connect.claudeAbout', action: 'chat.connect.signIn' };
const claudeToInstall: Way = { at: 'claude', about: 'chat.connect.claudeNeedsProgram', action: 'chat.connect.setUp' };
const signIns: readonly ConnectPlace[] = ['chatgpt', 'claude'];

/** The main ways to a first AI, for a computer where none can be used yet. */
function MainWays({ mine, hasClaude, hasLocal, hasMain, signedOut, onConnect }: {
  mine: readonly ConnectPlace[];
  hasClaude: boolean;
  /** Ollama stands above, with an AI that is ready or with the address where it should be. */
  hasLocal: boolean;
  /** The main button stands above. */
  hasMain: boolean;
  /** Their program is on this computer, without a sign-in. */
  signedOut: readonly ConnectPlace[];
  onConnect: (at: ConnectPlace) => void;
}) {
  const { t } = useI18n();
  const titleOf = useConnectionTitle();
  const ways: readonly Way[] = [
    { at: 'chatgpt', about: 'chat.connect.chatgptAbout', action: 'chat.connect.signIn' },
    { at: 'free', about: 'chat.connect.freeAbout', action: 'chat.connect.startFree' },
    hasClaude || signedOut.includes('claude') ? claude : claudeToInstall,
    { at: 'keys', about: 'chat.connect.withKeyAbout', action: 'chat.connect.connect' },
    { at: 'local', about: 'chat.connect.localAbout', action: 'chat.connect.setUp' },
  ];
  const open = ways.filter(({ at }) => (at === 'local' ? !hasLocal : !signIns.includes(at) || mine.includes(at)));
  return (
    <>
      {open.map(({ at, about, action }, index) => {
        const name = at === 'keys' ? t('chat.connect.withKey') : titleOf(at);
        const Button = index === 0 && !hasMain ? MainButton : QuietButton;
        return (
          <li key={at}>
            <span>
              <strong>{name}</strong>
              <span className={styles.value}>{t(signedOut.includes(at) ? 'chat.connect.needsSignIn' : about)}</span>
            </span>
            <Button className={styles.wayButton} aria-label={`${name}: ${t(action)}`} onClick={() => onConnect(at)}>{t(action)}</Button>
          </li>
        );
      })}
      <li><QuietButton className={styles.flush} onClick={() => onConnect('menu')}>{t('chat.connect.allWays')}</QuietButton></li>
    </>
  );
}

/** Ollama on another computer, which can take long to answer or is off. The other ways do not wait for it. */
function OllamaElsewhere({ address, local, onSetUp }: {
  address: string;
  local: Reading<LocalAiCapability>;
  onSetUp: () => void;
}) {
  const { t } = useI18n();
  const isAsked = !local.value && local.failure === undefined;
  const about = isAsked ? 'chat.connect.lookingAt' : local.value?.ollamaReachable ? 'chat.connect.noLocalFits' : 'chat.connect.noAnswerAt';
  return (
    <li>
      <span>
        <strong>Ollama</strong>
        <span role="status" className={styles.value}>{t(about, { address })}</span>
      </span>
      <QuietButton className={styles.wayButton} aria-label={`Ollama: ${t('chat.connect.setUp')}`} onClick={onSetUp}>{t('chat.connect.setUp')}</QuietButton>
    </li>
  );
}

/**
 * The first question of a new installation, in its place under the message box: what is found on this computer first,
 * then every other way. A message that waits for the answer goes out with it.
 */
export function WhoShouldAnswer({ found, isSending, onUse, onConnect }: {
  found: Reading<DetectedSubscription[]>;
  /** A message waits for the answer to this question. */
  isSending: boolean;
  onUse: (answerer: Answerer) => void;
  onConnect: (at: ConnectPlace) => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const mayUseComputer = useMay('host');
  const computer = useReading('computer', services.computer);
  const mine = signInsOn(computer);
  const local = useReading(mayUseComputer ? 'local' : null, services.localAis);
  /** The newest is the one the person got last. The others are behind "All ways". */
  const ready = local.value?.wholeContext.slice(0, 1) ?? [];
  const passedOn = ready.length ? [] : local.value?.passedOn.slice(0, 1) ?? [];
  const elsewhere = computer.value?.ollamaElsewhere;
  const hasLocal = ready.length + passedOn.length > 0;
  const isKnown = mine !== undefined && (!mayUseComputer || elsewhere !== undefined || local.value !== undefined || local.failure !== undefined);
  const isNothingReady = found.value ? !found.value.some(canBeUsed) : found.failure !== undefined;
  const first = { isMain: isNothingReady, action: isSending ? 'chat.connect.useAndSend' : 'chat.connect.use', onConnected: onUse } as const;
  const isTheirs = ({ next }: DetectedSubscription) => next === 'not-allowed';
  const signedOut = (found.value ?? []).filter(one => !isTheirs(one)).map(({ provider }) => programs[provider].connection);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <section aria-labelledby="who-should-answer" className={styles.who} data-needs-room>
      <Typography ref={heading} tabIndex={-1} id="who-should-answer" component="h2" className={styles.whoTitle}>
        {t('chat.start.whoShouldAnswer')}
      </Typography>
      {isSending && <Typography className={styles.waits}>{t('chat.start.waitsForAi')}</Typography>}
      <FoundHere found={isNothingReady ? { ...found, value: found.value?.filter(isTheirs) } : found} isSending={isSending} onUse={onUse} onConnect={onConnect}>
        {isKnown ? (
          <>
            <LocalRows
              names={ready}
              about={local.value && t(local.value.isOllamaHere ? 'chat.connect.localReady' : 'chat.connect.localReadyAt', { address: local.value.ollamaUrl })}
              {...first}
            />
            <PassedOnRows passedOn={passedOn} {...first} />
            {elsewhere !== undefined && !hasLocal && <OllamaElsewhere address={elsewhere} local={local} onSetUp={() => onConnect('local')} />}
            {isNothingReady ? (
              <MainWays {...{ mine, signedOut, onConnect }} hasClaude={computer.value?.hasClaude !== false} hasLocal={ready.length > 0 || elsewhere !== undefined} hasMain={hasLocal} />
            ) : (
              <li>
                <span>
                  <strong>{t('chat.connect.another')}</strong>
                  <span className={styles.value}>{t('chat.connect.anotherAbout')}</span>
                </span>
                <QuietButton className={styles.wayButton} onClick={() => onConnect('menu')}>{t('chat.connect.connect')}</QuietButton>
              </li>
            )}
          </>
        ) : <li role="status"><span className={styles.value}>{t('chat.connect.looking')}</span></li>}
      </FoundHere>
    </section>
  );
}
