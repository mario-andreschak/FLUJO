'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import styles from './Cards.module.css';

export function StandInLine({ id, standIn }: { id: string; standIn: NonNullable<FlujoChatMessage['standIn']> }) {
  const { t } = useI18n();
  return <p className={styles.change} data-message={id}>{t('agentBuild.standIn', { name: standIn.name, other: standIn.insteadOf })}</p>;
}
