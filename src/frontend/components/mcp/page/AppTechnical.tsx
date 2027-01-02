'use client';

import { useState } from 'react';
import { Alert, MenuItem, Switch } from '@mui/material';
import { useStateFromProp } from '@/frontend/hooks/useResetOnChange';
import PathField from '@/frontend/components/shared/PathField';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { startedByFlujo } from '@/utils/mcp/registry';
import { runsHere, type AppConfig } from './appFacts';
import type { AppChanges, AppProblem } from './appsStore';
import ConnectionForm from './ConnectionForm';
import SaveFailed from './SaveFailed';

const HOMES = ['host', 'isolated'] as const;

/** The folders are saved once they are complete, so nobody is told of half a path. */
function RootsField({ roots, onChange }: { roots: string[]; onChange: (roots: string[]) => void }) {
  const { t } = useI18n();
  const saved = roots.join('\n');
  const [typed, setTyped] = useStateFromProp(saved);
  const save = (text: string) => {
    const wanted = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (wanted.join('\n') !== saved) onChange(wanted);
  };
  return (
    <PathField
      several
      name="roots"
      label={t('apps.roots')}
      help={t('apps.roots.about')}
      value={typed}
      onChange={setTyped}
      onBlur={() => save(typed)}
      onChoose={text => { setTyped(text); save(text); }}
    />
  );
}

/** When an app runs, and which folders it may see. */
export function HowItRuns({ app, onChange }: { app: AppConfig; onChange: (changes: AppChanges) => void }) {
  const { t } = useI18n();
  useHasControl('alwaysOn', 'roots', runsHere(app) && 'runtimeHomeMode');
  return (
    <>
      <SettingRow label={t('apps.alwaysOn')} description={t('apps.alwaysOn.about')}>
        {({ id, descriptionId }) => (
          <Switch
            checked={app.alwaysOn === true}
            onChange={event => onChange({ alwaysOn: event.target.checked })}
            slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
          />
        )}
      </SettingRow>
      {runsHere(app) && (
        <Field
          select
          name="runtimeHomeMode"
          label={t('apps.home')}
          help={t('apps.home.about')}
          value={app.runtimeHomeMode === 'isolated' ? 'isolated' : 'host'}
          onChange={event => onChange({ runtimeHomeMode: HOMES.find(home => home === event.target.value) })}
        >
          {HOMES.map(home => <MenuItem key={home} value={home}>{t(`apps.home.${home}`)}</MenuItem>)}
        </Field>
      )}
      <RootsField roots={app.roots ?? []} onChange={roots => onChange({ roots })} />
    </>
  );
}

/** How an app is reached and what only people who know programs need. */
export default function AppTechnical({ app, needsClient, onChange, onSave }: {
  app: AppConfig;
  needsClient: boolean;
  onChange: (changes: AppChanges) => void;
  /** Resolves to what went wrong, or to nothing. */
  onSave: (changes: AppChanges) => Promise<AppProblem | undefined>;
}) {
  const { t } = useI18n();
  const [problem, setProblem] = useState<AppProblem>();
  const byFlujo = startedByFlujo(app);
  const letFlujoStart = async ({ name: _, ...changes }: AppChanges) => setProblem(await onSave(changes));
  const launch = 'launch' in app ? app.launch : undefined;
  return (
    <>
      {launch && (
        <Alert
          severity="info"
          action={byFlujo && <QuietButton changes onClick={() => void letFlujoStart(byFlujo)}>{t('apps.launch.letFlujo')}</QuietButton>}
        >
          {t('apps.launch.byHand', { command: [launch.command, ...launch.args ?? []].join(' ') })}
        </Alert>
      )}
      <SaveFailed problem={problem} />
      <ConnectionForm app={app} needsClient={needsClient} onSave={onSave} />
      <HowItRuns app={app} onChange={onChange} />
    </>
  );
}
