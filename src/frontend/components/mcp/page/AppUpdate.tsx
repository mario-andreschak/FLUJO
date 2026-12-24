'use client';

import { Box, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { MainButton, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import PlainText from './PlainText';
import type { useAppUpdate } from './useAppUpdate';

export type Updating = ReturnType<typeof useAppUpdate>;

/** What an update or an installation is doing, and how it went. */
export function UpdateProgress({ updating }: { updating: Updating }) {
  const { t } = useI18n();
  const { step, output, failed, keptAs, isDone, stop } = updating;
  return (
    <>
      <Stack direction="row" useFlexGap spacing={1} aria-live="polite" sx={{ flexWrap: 'wrap', alignItems: 'center', '&:empty': { display: 'none' } }}>
        {step && <StatusLabel state="working" label={t(`apps.update.step.${step}`)} />}
        {(step === 'install' || step === 'build') && <QuietButton onClick={stop}>{t('apps.tool.stop')}</QuietButton>}
        {isDone && !step && <StatusLabel state="done" label={t('apps.update.done')} />}
      </Stack>
      <Failed reason={failed}>{t('apps.update.failed')}</Failed>
      {keptAs && <Typography variant="body2" color="textSecondary">{t('apps.update.kept', { branch: keptAs })}</Typography>}
      {output && <PlainText label={t('apps.output')}>{output}</PlainText>}
    </>
  );
}

/** A newer version is there. */
export default function AppUpdate({ updating }: { updating: Updating }) {
  const { t, formatList } = useI18n();
  const { found: { value: info }, step, job } = updating;
  if (!info?.updateAvailable) return job === 'update' ? <UpdateProgress updating={updating} /> : null;
  return (
    <Stack component="section" aria-label={t('apps.update.ready')} spacing={1} sx={{ alignItems: 'flex-start' }}>
      <Typography>{t('apps.update.ready')}</Typography>
      {info.news.length > 0 && (
        <Box component="ul" sx={{ m: 0, pl: 3 }}>
          {info.news.map((message, at) => <Typography component="li" variant="body2" color="textSecondary" key={at} sx={{ overflowWrap: 'anywhere' }}>{message}</Typography>)}
        </Box>
      )}
      {info.hasLocalChanges && <Typography variant="body2">{t('apps.update.ownChanges', { files: formatList(info.dirtyFiles) })}</Typography>}
      <MainButton loading={step !== undefined} onClick={updating.update}>{t('apps.update.now')}</MainButton>
      {job === 'update' && <UpdateProgress updating={updating} />}
    </Stack>
  );
}
