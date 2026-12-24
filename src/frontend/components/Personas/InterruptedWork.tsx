"use client";

import { Alert, Button, Stack, Typography } from '@mui/material';

import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';

/** The way out for work that was stopped or lost in the middle: only a person can say how it goes on. */
export default function InterruptedWork({ personaId, taskId, title, busy, mutate }: {
  personaId: string;
  taskId: string;
  title?: string;
  busy: boolean;
  mutate: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const control = (action: 'retry' | 'restart') => void mutate(
    () => personasService.controlWorkItem(personaId, taskId, action),
    t('personas.tasks.restarted'),
  );
  return <Alert severity="warning" sx={{ '& .MuiAlert-message': { minWidth: 0, overflowWrap: 'anywhere' } }}>
    {title && <Typography variant="subtitle2">{title}</Typography>}
    <Typography variant="body2">{t('personas.interrupted.text')}</Typography>
    <Typography variant="body2" sx={{ mt: 0.5 }}>{t('personas.interrupted.help')}</Typography>
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mt: 1 }}>
      <Button size="small" color="inherit" variant="outlined" disabled={busy} startIcon={<ActionIcon.Resume />} onClick={() => control('retry')}>{t('personas.interrupted.goOn')}</Button>
      <Button size="small" color="inherit" disabled={busy} startIcon={<ActionIcon.Retry />} onClick={() => control('restart')}>{t('personas.interrupted.startAgain')}</Button>
    </Stack>
  </Alert>;
}
