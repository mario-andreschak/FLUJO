'use client';

import { useState } from 'react';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { LocalAiCapability } from '@/shared/types/model/localAis';
import { answererOfAi, type Answerer } from './answerers';
import { ConnectFailed } from './Failed';
import { useSetupServices } from './services';
import { useDoing } from './useDoing';
import styles from './Setup.module.css';

interface RowsProps {
  names: readonly string[];
  about?: string;
  isMain?: boolean;
  action?: 'chat.connect.use' | 'chat.connect.useAndSend';
  onConnected: (answerer: Answerer) => void;
}

/** The AIs that are ready in Ollama, each with one click. */
export function LocalRows({ names, about, isMain = false, action = 'chat.connect.use', onConnected }: RowsProps) {
  const { t } = useI18n();
  const { connectLocal } = useSetupServices();
  const [chosen, setChosen] = useState<string>();
  const connecting = useDoing();
  const Use = isMain ? MainButton : QuietButton;
  return (
    <>
      {names.map(name => (
        <li key={name}>
          <span>
            <strong>{name}</strong>
            {about && <span className={styles.value}>{about}</span>}
          </span>
          <Use
            className={styles.wayButton}
            loading={connecting.isBusy && name === chosen}
            disabled={connecting.isBusy && name !== chosen}
            aria-label={`${name}: ${t(action)}`}
            onClick={() => {
              setChosen(name);
              void connecting.run(() => connectLocal(name), ai => onConnected(answererOfAi(ai)));
            }}
          >
            {t(action)}
          </Use>
        </li>
      ))}
      {connecting.failed !== undefined && <li><ConnectFailed reason={connecting.failed} /></li>}
    </>
  );
}

/** The AIs Ollama only passes questions on to. Each says who answers, because that is where the chat goes. */
export function PassedOnRows({ passedOn, ...rest }: Pick<LocalAiCapability, 'passedOn'> & Omit<RowsProps, 'names' | 'about'>) {
  const { t } = useI18n();
  return passedOn.map(({ name, host }) => <LocalRows key={name} names={[name]} about={t('chat.connect.passedOnAbout', { host })} {...rest} />);
}
