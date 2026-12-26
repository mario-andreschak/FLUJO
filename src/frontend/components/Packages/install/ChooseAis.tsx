'use client';

import { MenuItem, Stack } from '@mui/material';
import { Field, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { InstallPreview } from '@/shared/types/package/install';
import type { Install } from './useInstall';

/** Which AI does the work: one that is here, or the one the package was made with. */
export default function ChooseAis({ inside: { models, installedModels }, install: { aiFor, chooseAi } }: { inside: InstallPreview; install: Install }) {
  const { t } = useI18n();
  if (models.length === 0) return null;
  return (
    <Section title={t('packages.install.chooseModels')} description={t('packages.install.chooseModelsHelp')}>
      <Stack spacing={2}>
        {models.map(({ id, displayName, onlyThere }) => (
          <Field key={id} select help={onlyThere && t('packages.install.onlyThere')} label={t('packages.install.insteadOf', { name: displayName })} value={aiFor(id)} onChange={event => chooseAi(id, event.target.value)} slotProps={{ select: { displayEmpty: true } }}>
            {installedModels.map(ai => <MenuItem key={ai.id} value={ai.id}>{ai.displayName}</MenuItem>)}
            {!onlyThere && <MenuItem value="">{t('packages.install.createNew', { name: displayName })}</MenuItem>}
          </Field>
        ))}
      </Stack>
    </Section>
  );
}
