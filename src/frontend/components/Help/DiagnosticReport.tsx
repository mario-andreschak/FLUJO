"use client";

import React, { useState } from 'react';
import { Alert, Box, TextField, Typography } from '@mui/material';
import { request } from '@/frontend/components/Settings/api';
import { saveAsFile } from '@/frontend/components/Settings/saveAsFile';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { formatDiagnosticReport } from '@/shared/types/diagnosticReport';

/** A report the person reads and shares themselves. Nothing is sent. */
export default function DiagnosticReport() {
  const { t } = useI18n();
  const [status, setStatus] = useState<'idle' | 'creating' | 'failed'>('idle');
  const [report, setReport] = useState<string | null>(null);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  useTimeout(() => setCopy('idle'), copy === 'copied' ? 2000 : null);

  const create = async () => {
    setStatus('creating');
    setCopy('idle');
    try {
      setReport(formatDiagnosticReport(await request('/api/diagnostics/report')));
      setStatus('idle');
    } catch {
      setStatus('failed');
    }
  };

  return (
    <>
      <Typography color="textSecondary">{t('settings.diagnostics.description')}</Typography>
      <QuietButton onClick={() => void create()} disabled={status === 'creating'} sx={{ ml: -1.5 }}>
        {t(status === 'creating' ? 'settings.diagnostics.creating' : 'settings.diagnostics.create')}
      </QuietButton>
      {status === 'failed' && <Alert severity="warning" sx={{ mt: 1 }}>{t('settings.diagnostics.failed')}</Alert>}
      {report && (
        <Box sx={{ mt: 1 }}>
          <TextField
            label={t('settings.diagnostics.preview')}
            value={report}
            multiline
            fullWidth
            minRows={8}
            maxRows={24}
            slotProps={{ input: { readOnly: true, sx: { typography: 'body2', fontFamily: 'var(--font-geist-mono)' } } }}
          />
          <Box sx={{ display: 'flex', flexWrap: 'wrap', ml: -1.5, mt: 1 }}>
            <QuietButton onClick={() => void navigator.clipboard.writeText(report).then(() => setCopy('copied'), () => setCopy('failed'))}>
              {t(copy === 'copied' ? 'settings.diagnostics.copied' : 'settings.diagnostics.copy')}
            </QuietButton>
            <QuietButton
              onClick={() => saveAsFile(
                new Blob([report], { type: 'text/plain;charset=utf-8' }),
                `flujo-diagnostic-report-${new Date().toISOString().slice(0, 10)}.txt`,
              )}
            >
              {t('settings.diagnostics.save')}
            </QuietButton>
          </Box>
          {copy === 'failed' && <Alert severity="info" sx={{ mt: 1 }}>{t('settings.diagnostics.copyFailed')}</Alert>}
        </Box>
      )}
    </>
  );
}
