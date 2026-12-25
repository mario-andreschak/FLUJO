'use client';

import { Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppConfig } from './appFacts';
import type { AppChanges } from './appsStore';
import { UpdateProgress, type Updating } from './AppUpdate';

/** The commands that make a downloaded app ready, and the way to a newer version. */
export default function AppInstallation({ app, updating, onChange }: {
  app: AppConfig;
  updating: Updating;
  onChange: (changes: AppChanges) => void;
}) {
  const { t } = useI18n();
  const { found, job } = updating;
  const hasCommand = Boolean(app._installCommand?.trim() || app._buildCommand?.trim());
  return (
    <>
      <Field
        name="installCommand"
        label={t('apps.help.installCommand')}
        placeholder="npm install"
        value={app._installCommand ?? ''}
        onChange={event => onChange({ _installCommand: event.target.value })}
      />
      <Field
        name="buildCommand"
        label={t('apps.help.buildCommand')}
        placeholder="npm run build"
        value={app._buildCommand ?? ''}
        onChange={event => onChange({ _buildCommand: event.target.value })}
      />
      {hasCommand && (
        <QuietButton loading={job?.step !== undefined} onClick={updating.installAndBuild} sx={{ alignSelf: 'flex-start' }}>{t('apps.install.now')}</QuietButton>
      )}
      {job?.kind === 'install' && <UpdateProgress updating={updating} />}
      {found.value?.isGitRepo && !found.value.updateAvailable && (
        <Typography variant="body2" color="textSecondary">{t('apps.update.newest')}</Typography>
      )}
      {found.value?.isGitRepo && (
        <QuietButton loading={found.isReadingAgain} onClick={updating.lookAgain} sx={{ alignSelf: 'flex-start' }}>{t('apps.update.look')}</QuietButton>
      )}
    </>
  );
}
