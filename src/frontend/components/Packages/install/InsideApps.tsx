'use client';

import { Link, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PackageDeclarationInfo, PackageServerInfo } from '@/shared/types/package/install';

function Values({ title, values }: { title: string; values: PackageDeclarationInfo[] }) {
  const { t } = useI18n();
  if (values.length === 0) return null;
  const from = ({ source, secretRef = '', globalVar = '' }: PackageDeclarationInfo) => {
    if (source === 'secret') return t('packages.install.fromSecret', { name: secretRef });
    if (source === 'global') return t('packages.install.fromGlobal', { name: globalVar });
    return t('packages.install.fromEnvironment');
  };
  return <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{title}: {values.map(value => `${value.name} (${from(value)})`).join(', ')}</Typography>;
}

/** The apps of a package: where each one comes from and what it gets. */
export default function InsideApps({ apps }: { apps: PackageServerInfo[] }) {
  const { t, formatList } = useI18n();
  return apps.map(app => (
    <Stack key={app.localName} spacing={0.25} sx={{ py: 1 }}>
      <Typography sx={{ fontWeight: 'fontWeightMedium', overflowWrap: 'anywhere' }}>{app.localName}</Typography>
      <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>
        {app.source}{' '}
        {app.link && <Link href={app.link} target="_blank" rel="noopener noreferrer nofollow">{t('packages.install.viewSource')}</Link>}
      </Typography>
      {app.argTemplates.length > 0 && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{t('packages.install.arguments')}: <code>{app.argTemplates.map(({ value }) => value).join(' ')}</code></Typography>}
      <Values title={t('packages.install.envVars')} values={app.env} />
      <Values title={t('packages.install.headers')} values={app.headers} />
      {app.disabled && <Typography variant="body2">{t('packages.install.shippedDisabled')}</Typography>}
      {app.requiredEnvMissing.length > 0 && <Typography variant="body2">{t('packages.install.serverWillDisable', { names: formatList(app.requiredEnvMissing) })}</Typography>}
    </Stack>
  ));
}
