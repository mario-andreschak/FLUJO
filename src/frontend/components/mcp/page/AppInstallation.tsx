'use client';

import { Typography } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppConfig } from './appFacts';
import type { AppChanges } from './appsStore';
import type { Updating } from './AppUpdate';

/** The commands that make a downloaded app ready, and the way to a newer version. */
export default function AppInstallation({ app, updating, isInstalling, onInstall, onChange }: {
  app: AppConfig;
  updating: Updating;
  isInstalling: boolean;
  onInstall: () => void;
  onChange: (changes: AppChanges) => void;
}) {
  const { t } = useI18n();
  const { found } = updating;
  useHasControl('_installCommand', '_buildCommand');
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
        <QuietButton changes loading={isInstalling} onClick={onInstall} sx={{ alignSelf: 'flex-start', ml: -1.5 }}>{t('apps.install.now')}</QuietButton>
      )}
      {found.value?.isGitRepo && !found.value.updateAvailable && (
        <Typography variant="body2" color="textSecondary">{t('apps.update.newest')}</Typography>
      )}
      {found.value?.isGitRepo && (
        <QuietButton changes loading={found.isReadingAgain} onClick={updating.lookAgain} sx={{ alignSelf: 'flex-start', ml: -1.5 }}>{t('apps.update.look')}</QuietButton>
      )}
    </>
  );
}
