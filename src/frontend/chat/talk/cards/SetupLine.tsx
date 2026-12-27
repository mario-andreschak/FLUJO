'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SetupChange } from '@/shared/types/chatPage';
import styles from './Cards.module.css';

const levels = { ask: 'chat.card.levelAsk', looks: 'chat.card.levelLooks', matters: 'chat.card.levelMatters', never: 'chat.card.levelNever' } as const;

/** What counts from here on. */
export function SetupLine({ id, change }: { id: string; change: SetupChange }) {
  const { t, formatList } = useI18n();
  const { answerer, folder, level, apps, instructions } = change;
  const parts = [
    answerer && t('chat.card.setupAnswerer', { name: answerer.name }),
    folder && t('chat.card.setupFolder', { folder: folder.name }),
    folder === null && t('chat.card.setupNoFolder'),
    level && t(levels[level]),
    apps && (apps.length ? t('chat.card.setupApps', { apps: formatList(apps) }) : t('chat.card.setupNoApps')),
    instructions && t('chat.card.setupInstructions'),
  ].filter(Boolean);
  return <p className={styles.change} data-message={id}>{t('chat.card.fromHere', { changes: parts.join(' · ') })}</p>;
}
