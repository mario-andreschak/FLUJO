'use client';

import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import { Chip } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { DraftSkill } from '../store';
import styles from './MessageBox.module.css';

/** The skills that go along with this message. */
export function SkillChips({ skills, onRemove }: { skills: readonly DraftSkill[]; onRemove: (key: string) => void }) {
  const { t } = useI18n();
  if (!skills.length) return null;
  return (
    <ul className={styles.skills} aria-label={t('chat.box.skills')}>
      {skills.map(({ key, name }) => (
        <li key={key}>
          <Chip size="small" icon={<AutoAwesomeOutlined />} label={name} title={name} onDelete={() => onRemove(key)} />
        </li>
      ))}
    </ul>
  );
}
