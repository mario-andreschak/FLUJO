'use client';

import { FormControlLabel, Radio, RadioGroup, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { LEVELS_TO_CHOOSE, type ApprovalLevel, type ChosenLevel } from '@/shared/types/approval';
import styles from './Setup.module.css';

/** How much the agent may do on its own. */
export function LevelChooser({ level, onChange }: { level?: ApprovalLevel; onChange: (level: ChosenLevel) => void }) {
  const { t } = useI18n();
  return (
    <RadioGroup
      aria-label={t('chat.box.level')}
      value={level ?? ''}
      onChange={event => onChange(event.target.value as ChosenLevel)}
    >
      {LEVELS_TO_CHOOSE.map(value => (
        <FormControlLabel
          key={value}
          value={value}
          control={<Radio />}
          className={styles.toolRow}
          label={(
            <>
              {t(`chat.box.level.${value}`)}
              <Typography component="span" variant="body2" color="textSecondary">{t(`chat.box.level.${value}.means`)}</Typography>
            </>
          )}
        />
      ))}
    </RadioGroup>
  );
}
