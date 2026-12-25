'use client';

import { FormControlLabel, MenuItem, Stack, Switch, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { RenameMode } from '@/utils/shared/packageRename';
import type { NewNames } from './useNewNames';

function NamesOf({ title, names: { candidates, rule, ruleError, names, changeRule, rename } }: { title: string; names: NewNames['agents'] }) {
  const { t } = useI18n();
  if (candidates.length === 0) return null;
  return (
    <Stack spacing={1.5}>
      <Field select label={title} value={rule.mode} onChange={event => changeRule({ mode: event.target.value as RenameMode })}>
        <MenuItem value="none">{t('packages.install.renameNone')}</MenuItem>
        <MenuItem value="prefix">{t('packages.install.renamePrefix')}</MenuItem>
        <MenuItem value="suffix">{t('packages.install.renameSuffix')}</MenuItem>
        <MenuItem value="regex">{t('packages.install.renameRegex')}</MenuItem>
      </Field>
      {rule.mode === 'prefix' && <Field label={t('packages.install.renamePrefix')} value={rule.prefix ?? ''} onChange={event => changeRule({ prefix: event.target.value })} />}
      {rule.mode === 'suffix' && <Field label={t('packages.install.renameSuffix')} value={rule.suffix ?? ''} onChange={event => changeRule({ suffix: event.target.value })} />}
      {rule.mode === 'regex' && (
        <>
          <Field label={t('packages.install.renameFind')} value={rule.pattern ?? ''} error={ruleError && t('packages.install.patternWrong')} onChange={event => changeRule({ pattern: event.target.value })} />
          <Field label={t('packages.install.renameReplace')} value={rule.replacement ?? ''} onChange={event => changeRule({ replacement: event.target.value })} />
          <FormControlLabel control={<Switch checked={rule.caseInsensitive === true} onChange={event => changeRule({ caseInsensitive: event.target.checked })} />} label={t('packages.install.renameCaseInsensitive')} />
        </>
      )}
      {candidates.map(({ key, original }) => (
        <Field key={key} label={original} value={names[key]} error={!names[key].trim() && t('packages.install.renameBlank')} onChange={event => rename(key, event.target.value)} />
      ))}
    </Stack>
  );
}

/** Other names for the agents and automations of a package. Only the names change. */
export default function ChangeNames({ names }: { names: NewNames }) {
  const { t } = useI18n();
  return (
    <Stack spacing={3}>
      <Typography variant="body2" color="textSecondary">{t('packages.install.renameHelp')}</Typography>
      <NamesOf title={t('packages.install.renameFlows')} names={names.agents} />
      <NamesOf title={t('packages.install.renameTriggers')} names={names.automations} />
    </Stack>
  );
}
