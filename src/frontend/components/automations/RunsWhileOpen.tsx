'use client';

import { Box, Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { SwitchRow } from '@/frontend/components/Settings/SavedRow';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import { isLocalHost } from '@/shared/utils/elicitationUrl';

const ADDRESS = '/api/start-with-computer';

interface StartsWithComputer {
  /** `null` where only the person can see to it. */
  starts: boolean | null;
}

/** What every automation needs, and the switch that takes care of it for those who look after this FLUJO. */
export default function RunsWhileOpen() {
  const { t } = useI18n();
  const reading = useReading<StartsWithComputer>(useMay('admin') ? ADDRESS : null);
  const starts = reading.value?.starts;
  return (
    <Box>
      <Typography variant="body2" color="textSecondary">
        {t(isLocalHost(window.location.hostname) ? 'automations.needs.open' : 'automations.needs.openThere')}
      </Typography>
      {typeof starts === 'boolean' && (
        <SwitchRow
          name="start-with-computer"
          label={t('automations.needs.startWithComputer')}
          stored={starts}
          save={async choice => reading.show(await request<StartsWithComputer>(ADDRESS, 'PUT', { starts: choice }))}
        />
      )}
    </Box>
  );
}
