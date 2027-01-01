'use client';

import { useEffect, useRef, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import EnvEditor from '@/frontend/components/mcp/MCPEnvManager/EnvEditor';
import type { SavedValues, ValuePlace, Values } from '@/frontend/components/shared/values/valuesInRows';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStateFromProp } from '@/frontend/hooks/useResetOnChange';
import { missingRequiredValues, withMcpValues } from '@/utils/mcp/values';
import { nameOfApp, runsHere, type AppConfig } from './appFacts';
import type { AppChanges, AppProblem } from './appsStore';
import SaveFailed from './SaveFailed';
import { draftIdOf, useAppValueDrafts } from './useAppValueDrafts';

function NameField({ name, onRename }: { name: string; onRename: (name: string) => Promise<AppProblem | undefined> }) {
  const { t } = useI18n();
  const [typed, setTyped] = useStateFromProp(name);
  const [problem, setProblem] = useState<AppProblem>();
  const save = async () => {
    const wanted = typed.trim();
    if (!wanted) setTyped(name);
    if (!wanted || wanted === name) return;
    const refused = await onRename(wanted);
    if (refused?.refused) setTyped(name);
    setProblem(refused);
  };
  return (
    <Field
      name="name"
      label={t('apps.name')}
      value={typed}
      onChange={event => setTyped(event.target.value)}
      error={problem && (problem.needsHostAccess ? t('apps.needsHostAccess') : <Reason says={t('settings.save.refused')}>{problem.message}</Reason>)}
      onBlur={() => void save()}
      onKeyDown={event => { if (event.key === 'Enter') void save(); }}
    />
  );
}

const SET_AT_EVERY_START = new Set(['FLUJO_PARENT_DATA_DIR', 'FLUJO_DATA_DIR', 'FLUJO_WORKSPACE']);

/** What a person can change, and what FLUJO sets itself whenever the app starts. */
function valuesOf(app: AppConfig, place: ValuePlace): { own: Values; fixed: SavedValues } {
  const all = (place === 'env' ? app.env : 'headers' in app ? app.headers : undefined) ?? {};
  const isFixed = ([name]: [string, unknown]) => SET_AT_EVERY_START.has(name);
  return {
    own: Object.fromEntries(Object.entries(all).filter(entry => !isFixed(entry))),
    fixed: Object.fromEntries(Object.entries(all).filter(isFixed)
      .map(([name, value]) => [name, typeof value === 'string' ? { value, metadata: { isSecret: false } } : value])),
  };
}

/** What the app is called and what it needs to know: keys, addresses, choices. */
export default function AppSettings({ app, onRename, onSave }: {
  app: AppConfig;
  /** Both resolve to what went wrong, or to nothing. */
  onRename: (name: string) => Promise<AppProblem | undefined>;
  onSave: (changes: AppChanges) => Promise<AppProblem | undefined>;
}) {
  const { t } = useI18n();
  const [problem, setProblem] = useState<AppProblem>();
  const place: ValuePlace = runsHere(app) ? 'env' : 'headers';
  const missing = missingRequiredValues(app);
  useHasControl('name', place);
  const drafts = useAppValueDrafts();
  const draftId = draftIdOf(app.name, place);
  const lastName = useRef(app.name);
  useEffect(() => {
    drafts.rename(lastName.current, app.name);
    lastName.current = app.name;
  }, [app.name, drafts]);
  const { own, fixed } = valuesOf(app, place);
  const values = { ...Object.fromEntries(missing.map(name => [name, { value: '', metadata: { isSecret: true } }])), ...own };

  const save = async (typed: SavedValues) => {
    const next = { ...fixed, ...typed };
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
        <EnvEditor
          key={place}
          serverName={t(place === 'env' ? 'apps.values' : 'apps.headers')}
          initialEnv={values}
          draft={drafts.get(draftId)}
          place={place}
          missing={missing}
          onDraft={rows => drafts.set(draftId, rows)}
          onSave={save}
        />
      </div>
      <SaveFailed problem={problem} />
    </Stack>
  );
}
