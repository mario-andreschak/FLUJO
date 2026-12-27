'use client';

import { FormControlLabel, Radio, RadioGroup, Typography } from '@mui/material';
import { useMay, useWhoGivesRights } from '@/frontend/access/rights';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { LEVELS_TO_CHOOSE, stricterLevel, type ChosenLevel, type DemandedLevel } from '@/shared/types/approval';
import { levelThatCounts, type ChatSetup } from '@/shared/types/chatPage';
import styles from './Setup.module.css';

function Demand({ level }: { level: DemandedLevel }) {
  const { t } = useI18n();
  const mayChange = useMay('host');
  const names = useWhoGivesRights();
  return (
    <div className={styles.demand}>
      <Typography>{t(`chat.box.level.demand.${level}`)}</Typography>
      {mayChange && <QuietButton href="/settings?section=approvals">{t('chat.setup.changeInSettings')}</QuietButton>}
      {!mayChange && names && <Typography variant="body2" color="textSecondary">{t('chat.box.level.demand.who', { names })}</Typography>}
    </div>
  );
}

/** How much the agent may do on its own. */
export function LevelChooser({ setup: { level, atLeast }, onChange }: { setup: Partial<Pick<ChatSetup, 'level' | 'atLeast'>>; onChange: (level: ChosenLevel) => void }) {
  const { t } = useI18n();
  return (
    <>
      {atLeast && <Demand level={atLeast} />}
      <RadioGroup
        aria-label={t('chat.box.level')}
        value={level ? levelThatCounts({ level, atLeast }) : ''}
        onChange={event => onChange(event.target.value as ChosenLevel)}
      >
        {LEVELS_TO_CHOOSE.map(value => (
          <FormControlLabel
            key={value}
            value={value}
            disabled={atLeast && stricterLevel(value, atLeast) !== value}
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
    </>
  );
}
