'use client';

import { useState } from 'react';
import { Alert, AlertTitle, Stack } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { Field, Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import RegistryAccountSettings from '../RegistryAccountSettings';
import type { PackageFile } from './usePackageFile';

/** The last page: what the package is called, and whether it becomes a file or goes into the directory. */
export default function NameAndGive({ file }: { file: PackageFile }) {
  const { t } = useI18n();
  const { about, describe, missing, done } = file;
  const published = done && 'published' in done ? done.published : undefined;
  const needsAccount = ['not_authenticated', 'unauthorized', 'unconfirmed'].includes(published?.code ?? '');
  const [showsAccount, setShowsAccount] = useState(false);
  return (
    <Stack spacing={2.5}>
      <Field required label={t('packages.wizard.packageName')} error={missing.name && t('packages.wizard.nameNeeded')} value={about.name} onChange={event => describe({ name: event.target.value })} />
      <Field required label={t('packages.wizard.version')} help={t('packages.wizard.semverHelp')} error={missing.version && t('packages.wizard.versionWrong')} value={about.version} onChange={event => describe({ version: event.target.value })} />
      <Field multiline minRows={2} label={t('packages.wizard.description')} value={about.description} onChange={event => describe({ description: event.target.value })} />
      <Field label={t('packages.wizard.tags')} value={about.tags} onChange={event => describe({ tags: event.target.value })} />
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap' }}>
        <MainButton onClick={file.save} loading={file.isBusy}>{t('packages.wizard.download')}</MainButton>
        <QuietButton onClick={file.publish} disabled={file.isBusy}>{t('packages.wizard.publish')}</QuietButton>
      </Stack>
      <Failed reason={file.failed}>{t('packages.wizard.buildFailed')}</Failed>
      {done && 'fileName' in done && <Alert severity="success">{t('packages.wizard.saved', { file: done.fileName })}</Alert>}
      {published?.ok && (
        <Alert severity="success">
          {t('packages.wizard.live', { name: published.name || file.name, version: published.version || file.version })}{' '}
          {published.url && <a href={published.url} target="_blank" rel="noreferrer">{published.url}</a>}
        </Alert>
      )}
      {needsAccount && <Alert severity="warning">{t(published?.code === 'unconfirmed' ? 'packages.wizard.confirmFirst' : 'packages.wizard.signInFirst')}</Alert>}
      {published && !published.ok && !needsAccount && <Failed reason={published.error ?? ''}>{t('packages.wizard.publishFailed')}</Failed>}
      {done && done.warnings.length > 0 && (
        <Alert severity="warning">
          <AlertTitle>{t('packages.wizard.warnings')}</AlertTitle>
          {done.warnings.map(warning => <div key={warning}>{warning}</div>)}
        </Alert>
      )}
      <Fold title={t('agents.package.account')} open={showsAccount || needsAccount} onToggle={setShowsAccount}><RegistryAccountSettings /></Fold>
    </Stack>
  );
}
