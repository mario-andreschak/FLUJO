'use client';

import { Stack } from '@mui/material';
import { Field, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { InstallPreview, PackageGlobalInfo, PackageSecretInfo } from '@/shared/types/package/install';
import type { Install } from './useInstall';

/** Keys and values the package does not bring along. Each of them can wait. */
export default function NeededValues({ inside: { globalDetails = [] }, install: { neededKeys, keys, typeKey, values, typeValue } }: { inside: InstallPreview; install: Install }) {
  const { t, formatList } = useI18n();
  if (neededKeys.length + globalDetails.length === 0) return null;
  const helpOf = (isHere: boolean, { usedBy }: PackageSecretInfo | PackageGlobalInfo, description?: string) => [
    description,
    usedBy.length > 0 && t('packages.install.usedBy', { names: formatList(usedBy.map(({ name }) => name)) }),
    isHere && t('packages.install.alreadySaved'),
  ].filter(Boolean).join(' ');
  return (
    <Section title={t('packages.install.needed')} description={t('packages.install.neededHelp')}>
      <Stack spacing={2}>
        {neededKeys.map(secret => (
          <Field
            key={secret.key}
            type="password"
            autoComplete="off"
            label={secret.description || secret.key}
            help={helpOf(secret.provided, secret)}
            value={keys[secret.key] ?? ''}
            onChange={event => typeKey(secret.key, event.target.value)}
          />
        ))}
        {globalDetails.map(value => (
          <Field
            key={value.name}
            type={value.isSecret ? 'password' : 'text'}
            autoComplete="off"
            label={value.name}
            help={helpOf(value.present, value, value.description)}
            value={values[value.name] ?? ''}
            onChange={event => typeValue(value.name, event.target.value)}
          />
        ))}
      </Stack>
    </Section>
  );
}
