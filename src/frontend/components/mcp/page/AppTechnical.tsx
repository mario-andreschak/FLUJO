'use client';

import { Alert, MenuItem, Switch } from '@mui/material';
import PathField from '@/frontend/components/shared/PathField';
import { Field, QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { startedByFlujo } from '@/utils/mcp/registry';
import { runsHere, type AppConfig } from './appFacts';
import type { AppChanges, SaveProblem } from './appsStore';
import ConnectionForm from './ConnectionForm';

const HOMES = ['host', 'isolated'] as const;

/** How an app is reached and what only people who know programs need. */
export default function AppTechnical({ app, needsClient, onChange, onSave }: {
  app: AppConfig;
  needsClient: boolean;
  onChange: (changes: AppChanges) => void;
  /** Resolves to what went wrong, or to nothing. */
  onSave: (changes: AppChanges) => Promise<SaveProblem | undefined>;
}) {
  const { t } = useI18n();
  const byFlujo = startedByFlujo(app);
  const launch = 'launch' in app ? app.launch : undefined;
  return (
    <>
      {launch && (
        <Alert
          severity="info"
          action={byFlujo && <QuietButton onClick={() => void onSave({ ...byFlujo, name: app.name })}>{t('apps.launch.letFlujo')}</QuietButton>}
        >
          {t('apps.launch.byHand', { command: [launch.command, ...launch.args ?? []].join(' ') })}
        </Alert>
      )}
      <ConnectionForm app={app} needsClient={needsClient} onSave={onSave} />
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
      <PathField
        several
        name="roots"
        label={t('apps.roots')}
        help={t('apps.roots.about')}
        value={(app.roots ?? []).join('\n')}
        onChange={text => onChange({ roots: text ? text.split(/\r?\n/) : [] })}
      />
    </>
  );
}
