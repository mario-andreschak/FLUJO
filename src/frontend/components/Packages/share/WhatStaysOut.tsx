'use client';

import { Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import { Field, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ResolveResult } from '@/frontend/services/packages';
import { wordsOfKey } from '../wordsOfKey';
import AddPrivateText from './AddPrivateText';
import LookAgain from './LookAgain';
import { shownSecretName } from './packageParts';
import PrivateTextList from './PrivateTextList';
import type { PackageContents } from './usePackageContents';
import type { PrivateTexts } from './usePrivateTexts';

/** What the earlier package left out, and nothing here has again. The texts themselves are never in a package. */
function missingNames(imported: PackageContents['imported'], { secrets }: ResolveResult, { texts, hasLooked }: PrivateTexts): string[] {
  if (!imported || !hasLooked) return [];
  const known = new Set([...secrets.map(({ name }) => name), ...texts.map(({ suggestedSecretName }) => suggestedSecretName)]);
  return imported.secretNames.filter(name => !known.has(name));
}

/** Keys, values and private texts: they stay here, and whoever installs the package enters their own. */
export default function WhatStaysOut({ contents, found, texts }: { contents: PackageContents; found: ResolveResult; texts: PrivateTexts }) {
  const { t } = useI18n();
  const { secrets: keys, globals: values } = found;
  return (
    <Stack spacing={3}>
      {keys.length > 0 && (
        <Section title={t('packages.wizard.entitySecrets')} description={t('packages.wizard.entitySecretsHelp')}>
          {keys.map(({ name, description }) => {
            const isAsked = !contents.withoutKeys.includes(name);
            return (
              <FormControlLabel
                key={name}
                control={<Checkbox checked={isAsked} onChange={event => contents.askForKey(name, event.target.checked)} slotProps={{ input: { 'aria-label': t('packages.wizard.includeSecretAria', { name: shownSecretName(name) }) } }} />}
                label={(
                  <>
                    <Typography sx={{ overflowWrap: 'anywhere' }}>{shownSecretName(name)}</Typography>
                    <Typography variant="body2" color="textSecondary">{isAsked ? wordsOfKey(description, t) : t('packages.wizard.excluded')}</Typography>
                  </>
                )}
                sx={{ display: 'flex', '& .MuiFormControlLabel-label': { minWidth: 0 } }}
              />
            );
          })}
        </Section>
      )}
      {values.length > 0 && (
        <Section title={t('packages.wizard.globals')} description={t('packages.wizard.globalsHelp')}>
          <Stack spacing={2}>
            {values.map(({ name, isSecret }) => (
              <Field
                key={name}
                label={name}
                help={isSecret ? t('packages.wizard.secretGlobalHelp') : undefined}
                value={contents.descriptions[name] ?? ''}
                onChange={event => contents.describe(name, event.target.value)}
              />
            ))}
          </Stack>
        </Section>
      )}
      <Stack>
        <PrivateTextList texts={texts} missing={missingNames(contents.imported, found, texts)} />
        <AddPrivateText selection={contents.chosen} onAdd={texts.add} />
        <LookAgain texts={texts} models={contents.parts.value?.modelIds ?? []} />
      </Stack>
    </Stack>
  );
}
