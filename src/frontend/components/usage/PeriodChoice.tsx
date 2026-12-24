'use client';

import { useId, useState } from 'react';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import { Box, Button, Menu, MenuItem, Stack } from '@mui/material';
import { Field, MainButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PERIODS, periodNamed, periodOfDays, type Period } from './period';
import { useUsageWords } from './useUsageWords';

export interface PeriodChoiceProps {
  period: Period;
  today: string;
  onChoose: (period: Period) => void;
}

/** Which days the numbers are for. */
export default function PeriodChoice({ period, today, onChoose }: PeriodChoiceProps) {
  const { t } = useI18n();
  const words = useUsageWords();
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [days, setDays] = useState<{ from: string; to: string }>();
  const chosen = days && periodOfDays(days.from, days.to);

  return (
    <>
      <Button
        id={`${id}-button`}
        variant="outlined"
        color="inherit"
        endIcon={<ExpandMoreRounded />}
        aria-label={`${t('usage.period')}: ${words.period(period)}`}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-controls={anchor ? `${id}-menu` : undefined}
        onClick={event => setAnchor(event.currentTarget)}
      >
        {words.period(period)}
      </Button>
      <Menu
        id={`${id}-menu`}
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ list: { 'aria-labelledby': `${id}-button` } }}
      >
        {PERIODS.map(name => (
          <MenuItem
            key={name}
            role="menuitemradio"
            aria-checked={period.name === name}
            selected={period.name === name}
            onClick={() => {
              setAnchor(null);
              onChoose(periodNamed(name, today));
            }}
          >
            {t(`usage.period.${name}`)}
          </MenuItem>
        ))}
        <MenuItem
          role="menuitemradio"
          aria-checked={period.name === 'days'}
          selected={period.name === 'days'}
          onClick={() => {
            setAnchor(null);
            setDays(period.name === 'all' ? periodNamed('30', today) : { from: period.from, to: period.to });
          }}
        >
          {t('usage.period.days')}
        </MenuItem>
      </Menu>
      <Sheet open={days !== undefined} title={t('usage.period.daysTitle')} onClose={() => setDays(undefined)}>
        <Box
          component="form"
          onSubmit={(event) => {
            event.preventDefault();
            if (chosen) onChoose(chosen);
            setDays(undefined);
          }}
        >
          <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
            <Field type="date" label={t('usage.period.from')} value={days?.from ?? ''} onChange={event => setDays({ from: event.target.value, to: days?.to ?? '' })} />
            <Field type="date" label={t('usage.period.to')} value={days?.to ?? ''} onChange={event => setDays({ from: days?.from ?? '', to: event.target.value })} />
            <MainButton type="submit">{t('usage.period.show')}</MainButton>
          </Stack>
        </Box>
      </Sheet>
    </>
  );
}
