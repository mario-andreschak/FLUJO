'use client';

import { FormControlLabel, Radio, RadioGroup, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import styles from './Setup.module.css';

export type Level = ChatSetup['level'];

export const levelWords = {
  ask: { name: 'chat.setup.level.ask', about: 'chat.setup.level.askHelp' },
  matters: { name: 'chat.setup.level.matters', about: 'chat.setup.level.mattersHelp' },
  never: { name: 'chat.setup.level.never', about: 'chat.setup.level.neverHelp' },
} as const satisfies Record<Level, { name: string; about: string }>;

const levels = Object.keys(levelWords) as Level[];

/** How much the agent may do on its own. */
export function LevelChooser({ level, onChange }: { level: Level; onChange: (level: Level) => void }) {
  const { t } = useI18n();
  return (
    <RadioGroup
      aria-label={t('chat.setup.level')}
      value={level}
      onChange={event => onChange(event.target.value as Level)}
    >
      {levels.map(value => (
        <FormControlLabel
          key={value}
          value={value}
          control={<Radio />}
          className={styles.toolRow}
          label={(
            <>
              {t(levelWords[value].name)}
              <Typography component="span" variant="body2" color="textSecondary">{t(levelWords[value].about)}</Typography>
            </>
          )}
        />
      ))}
    </RadioGroup>
  );
}
