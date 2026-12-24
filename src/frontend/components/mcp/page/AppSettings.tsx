'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import EnvEditor from '@/frontend/components/mcp/MCPEnvManager/EnvEditor';
import type { SavedValues, ValuePlace, Values } from '@/frontend/components/shared/values/valueRows';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStateFromProp } from '@/frontend/hooks/useResetOnChange';
import { missingRequiredValues, withMcpValues } from '@/utils/mcp/values';
import { nameOfApp, runsHere, type AppConfig } from './appFacts';
import type { AppChanges, SaveProblem } from './appsStore';
import SaveFailed from './SaveFailed';

function NameField({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const { t } = useI18n();
  const [typed, setTyped] = useStateFromProp(name);
  const save = () => {
    const wanted = typed.trim();
    if (!wanted) setTyped(name);
    else if (wanted !== name) onRename(wanted);
  };
  return (
    <Field
      name="name"
      label={t('apps.name')}
      value={typed}
      onChange={event => setTyped(event.target.value)}
      onBlur={save}
      onKeyDown={event => { if (event.key === 'Enter') save(); }}
    />
  );
}

const valuesOf = (app: AppConfig, place: ValuePlace): Values => (place === 'env' ? app.env : 'headers' in app ? app.headers : undefined) ?? {};

/** What the app is called and what it needs to know: keys, addresses, choices. */
export default function AppSettings({ app, onRename, onSave }: {
  app: AppConfig;
  onRename: (name: string) => void;
  /** Resolves to what went wrong, or to nothing. */
  onSave: (changes: AppChanges) => Promise<SaveProblem | undefined>;
}) {
  const { t } = useI18n();
  const [problem, setProblem] = useState<SaveProblem>();
  const place: ValuePlace = runsHere(app) ? 'env' : 'headers';
  const missing = missingRequiredValues(app);
  const values = { ...Object.fromEntries(missing.map(name => [name, { value: '', metadata: { isSecret: true } }])), ...valuesOf(app, place) };

  const save = async (next: SavedValues) => {
    const { requiredValues } = withMcpValues(app, { [place]: next });
    const refused = await onSave({ [place]: next, ...(requiredValues ? { requiredValues } : {}) });
    setProblem(refused);
    if (refused) throw new Error(refused.message);
  };

  return (
    <Stack spacing={2}>
      <NameField name={nameOfApp(app)} onRename={onRename} />
      <div>
        <Typography component="h4" sx={{ fontWeight: 570, mb: 1 }}>{t(place === 'env' ? 'apps.values' : 'apps.headers')}</Typography>
        <EnvEditor serverName={t(place === 'env' ? 'apps.values' : 'apps.headers')} initialEnv={values} place={place} missing={missing} onSave={save} />
      </div>
      <SaveFailed problem={problem} />
    </Stack>
  );
}
