'use client';

import { Stack, Typography } from '@mui/material';
import { Field, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PackageValueUse } from '@/shared/types/package/install';
import { wordsOfKey } from '../wordsOfKey';
import type { Install } from './useInstall';

/** Who gets a value, and where that sends it. */
function whereItGoes({ type, name, addresses = [], runsHere }: PackageValueUse, { t, formatList }: ReturnType<typeof useI18n>): string {
  if (type === 'flow' || type === 'plannedExecution') return t('packages.install.usedBy', { names: name });
  if (addresses.length > 0) return t(type === 'model' ? 'packages.install.goesToAi' : 'packages.install.goesToWebApp', { address: formatList(addresses), name });
  if (type === 'model') return t('packages.install.usedBy', { names: name });
  return t(runsHere ? 'packages.install.goesToAppHere' : 'packages.install.goesToApp', { name });
}

/** What a field is for. Where a value goes that is saved here already stands out, because nobody types it. */
function Help({ description, uses, isSaved }: { description?: string; uses: PackageValueUse[]; isSaved: boolean }) {
  const i18n = useI18n();
  return (
    <>
      {description && <>{description}<br /></>}
      {isSaved && <>{i18n.t('packages.install.alreadySaved')}<br /></>}
      {uses.map(use => (
        <Typography key={`${use.type} ${use.name}`} component="span" variant="inherit" sx={{ display: 'block', overflowWrap: 'anywhere', ...(isSaved ? { color: 'text.primary', fontWeight: 570 } : {}) }}>
          {whereItGoes(use, i18n)}
        </Typography>
      ))}
    </>
  );
}

/** Keys and values the package does not bring along. Each of them can wait. */
export default function NeededValues({ install: { neededKeys, keys, typeKey, neededValues, values, typeValue } }: { install: Install }) {
  const { t } = useI18n();
  if (neededKeys.length + neededValues.length === 0) return null;
  return (
    <Section title={t('packages.install.needed')} description={t('packages.install.neededHelp')}>
      <Stack spacing={2}>
        {neededKeys.map(secret => (
          <Field
            key={secret.key}
            type="password"
            autoComplete="off"
            label={wordsOfKey(secret.description, t) || secret.key}
            help={<Help uses={secret.usedBy} isSaved={secret.provided} />}
            value={keys[secret.key] ?? ''}
            onChange={event => typeKey(secret.key, event.target.value)}
          />
        ))}
        {neededValues.map(value => (
          <Field
            key={value.name}
            type={value.isSecret ? 'password' : 'text'}
            autoComplete="off"
            label={value.name}
            help={<Help description={wordsOfKey(value.description, t)} uses={value.usedBy} isSaved={value.present} />}
            value={values[value.name] ?? ''}
            onChange={event => typeValue(value.name, event.target.value)}
          />
        ))}
      </Stack>
    </Section>
  );
}
