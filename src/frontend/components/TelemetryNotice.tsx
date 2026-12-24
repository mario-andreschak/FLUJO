'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Snackbar,
  Typography,
} from '@mui/material';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { createLogger } from '@/utils/logger';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useBehindDialog } from '@/frontend/hooks/useBehindDialog';

const log = createLogger('frontend/components/TelemetryNotice');

/** Long enough to read; short enough not to hide a phone's main button for good. */
export const TELEMETRY_NOTICE_SECONDS = 20;

interface CheckResult {
  enabled: boolean;
  attempted: boolean;
  sent: boolean;
  shouldNotify: boolean;
}

export default function TelemetryNotice() {
  const { settings, settingsHydrated, updateSettings } = useStorage();
  const { t } = useI18n();
  const { place, behind } = useBehindDialog();
  const checked = useRef(false);
  const [result, setResult] = useState<CheckResult | null>(null);

  useEffect(() => {
    if (!settingsHydrated || checked.current) return;
    checked.current = true;

    fetch('/api/telemetry/daily-active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
      .then(async response => {
        if (!response.ok) return null;
        return (await response.json()) as CheckResult;
      })
      .then(value => {
        if (value?.shouldNotify) setResult(value);
      })
      .catch(error => {
        // Telemetry is best-effort and never merits an application error.
        log.debug('Daily telemetry check failed', error);
      });
  }, [settingsHydrated]);

  const updateTelemetry = async (
    patch: Partial<{ enabled: boolean; dailyNotice: boolean }>,
  ) => {
    const current = {
      enabled: settings.telemetry?.enabled !== false,
      dailyNotice: settings.telemetry?.dailyNotice,
    };
    await updateSettings({
      ...settings,
      telemetry: { ...current, ...patch },
    });
    setResult(null);
  };

  return (
    <Box ref={place} sx={{ display: 'contents' }}>
      {!behind && (
        <Snackbar
          open={Boolean(result)}
          autoHideDuration={TELEMETRY_NOTICE_SECONDS * 1000}
          onClose={(_event, reason) => {
            if (reason === 'escapeKeyDown' || reason === 'timeout') setResult(null);
          }}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
          sx={{ maxWidth: 720 }}
        >
          <Alert
            severity="info"
            variant="filled"
            closeText={t('common.close')}
            onClose={() => setResult(null)}
            sx={{ width: '100%' }}
          >
            <Typography variant="body2">
              {t(result?.sent ? 'telemetry.notice.sent' : 'telemetry.notice.notSent')}
            </Typography>
            <Box sx={{ display: 'flex', gap: 1, mt: 1, flexWrap: 'wrap' }}>
              <Button
                color="inherit"
                size="small"
                variant="outlined"
                onClick={() => updateTelemetry({ enabled: false })}
              >
                {t('telemetry.notice.turnOff')}
              </Button>
              {settings.telemetry?.dailyNotice === true && (
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => updateTelemetry({ dailyNotice: false })}
                >
                  {t('telemetry.notice.dismissForever')}
                </Button>
              )}
            </Box>
          </Alert>
        </Snackbar>
      )}
    </Box>
  );
}
