'use client';

import { useId, useState, type ReactNode } from 'react';
import { Stack, Switch, Typography } from '@mui/material';
import ChangeHistoryDialog from '@/frontend/components/shared/sharedEditing/ChangeHistoryDialog';
import UsedByList from '@/frontend/components/shared/UsedByList';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useEditLease } from '@/frontend/hooks/useEditLease';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import type { WhereUsedRef } from '@/utils/shared/whereUsed';
import AppAbilities from './AppAbilities';
import { nameOfApp, type AppConfig, type AppState } from './appFacts';
import AppForOthers from './AppForOthers';
import AppInstallation from './AppInstallation';
import AppPermissions from './AppPermissions';
import AppPresets from './AppPresets';
import AppSettings from './AppSettings';
import AppSignIn from './AppSignIn';
import AppStateText from './AppStateText';
import AppTechnical from './AppTechnical';
import AppTrouble from './AppTrouble';
import AppUpdate from './AppUpdate';
import type { AppChanges, SaveProblem } from './appsStore';
import Part from './Part';
import SaveFailed from './SaveFailed';
import type { ToolToTry } from './useAppAddress';
import { useAppLine } from './useAppLine';
import { useAppUpdate } from './useAppUpdate';

export interface AppDetailsProps {
  app: AppConfig;
  status?: AppStatus;
  state?: AppState;
  line: string;
  problem?: SaveProblem;
  usedBy?: readonly WhereUsedRef[];
  /** The tool that is open to try. */
  tool?: ToolToTry;
  /** Everything that can be done with the whole app. */
  menu: ReactNode;
  onTool: (name: string | undefined) => void;
  /** Resolves when it is saved. */
  onChange: (changes: AppChanges) => Promise<unknown>;
  /** Resolves to what went wrong, or to nothing. */
  onSave: (changes: AppChanges) => Promise<SaveProblem | undefined>;
  onRename: (name: string) => void;
  onRestart: () => void;
  onLook: () => void;
  onComputer: () => void;
  /** An older version was brought back. */
  onRestored: () => void;
}

const USES_THE_COMPUTER = new Set(['browser', 'screen']);

/** Everything about one app. Every change is saved by itself; only what makes the app start anew has a button. */
export default function AppDetails({ app, status, state, line, problem, usedBy, tool, menu, ...act }: AppDetailsProps) {
  const { t, formatList } = useI18n();
  const lineOf = useAppLine();
  const titleId = useId();
  const { enabled: hasManyPeople, others } = useEditLease('mcp-server', app.name, true, { registerBase: false });
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [needsClient, setNeedsClient] = useState(false);
  const updating = useAppUpdate(app, isOn => act.onChange({ disabled: !isOn }));
  const { source } = app;

  return (
    <Stack component="section" aria-labelledby={titleId} spacing={2.5} sx={{ minWidth: 0, pb: 4 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Typography id={titleId} component="h2" variant="h2" sx={{ overflowWrap: 'anywhere' }}>{nameOfApp(app)}</Typography>
          <Typography variant="body2" color="textSecondary">{line}</Typography>
          <div role="status">{state && <AppStateText state={state} />}</div>
          <div aria-live="polite">
            {others.length > 0 && (
              <Typography variant="body2" color="textSecondary">{t('aiModels.alsoChanging', { names: formatList(others.map(({ name }) => name)) })}</Typography>
            )}
            {problem && (problem.refused
              ? <SaveFailed problem={problem} />
              : <Typography variant="body2" color="error">{t('aiModels.savesLater')}</Typography>)}
          </div>
        </div>
        {menu}
      </Stack>
      <SettingRow label={t('apps.isOn')}>
        {({ id }) => (
          <Switch data-tour="app-switch" checked={!app.disabled} onChange={event => void act.onChange({ disabled: !event.target.checked })} slotProps={{ input: { id } }} />
        )}
      </SettingRow>
      <AppSignIn
        app={app}
        state={state}
        authorization={status?.stdioOAuth}
        onLook={act.onLook}
        onRestart={act.onRestart}
        onNeedsClient={() => setNeedsClient(true)}
      />
      {state?.kind === 'broken' && <AppTrouble app={app} state={state} onRestart={act.onRestart} onSave={act.onSave} />}
      <AppUpdate updating={updating} />
      <AppAbilities app={app} state={state} status={status} tool={tool} onTool={act.onTool} />
      {usedBy && usedBy.length > 0 && <UsedByList refs={usedBy} title={lineOf(undefined, usedBy.length)} unused={t('apps.unused')} />}
      <Stack component="section" aria-label={t('apps.settings')} spacing={2}>
        <Typography component="h3" sx={{ fontWeight: 600 }}>{t('apps.settings')}</Typography>
        <AppSettings app={app} onRename={act.onRename} onSave={act.onSave} />
        {source?.type === 'mcpb' && <Typography variant="body2" color="textSecondary">{t('apps.bundle.source', { version: source.version })}</Typography>}
        {USES_THE_COMPUTER.has(app.name) && <QuietButton onClick={act.onComputer} sx={{ alignSelf: 'flex-start' }}>{t('apps.computer')}</QuietButton>}
      </Stack>
      <div>
        <Part title={t('apps.may')}><AppPermissions app={app} onChange={act.onChange} /></Part>
        <Part title={t('apps.presets')}><AppPresets app={app} state={state} onChange={act.onChange} /></Part>
        <Part title={t('apps.others')}><AppForOthers app={app} onChange={act.onChange} /></Part>
        <Part title={t('apps.technical')} wanted={needsClient} onFold={() => setNeedsClient(false)}>
          <AppTechnical app={app} needsClient={needsClient} onChange={act.onChange} onSave={act.onSave} />
        </Part>
        {updating.folder && (
          <Part title={t('apps.install')}><AppInstallation app={app} updating={updating} onChange={act.onChange} /></Part>
        )}
      </div>
      {hasManyPeople && (
        <>
          <QuietButton onClick={() => setIsHistoryOpen(true)} sx={{ alignSelf: 'flex-start' }}>{t('common.whoChangedWhat')}</QuietButton>
          <ChangeHistoryDialog open={isHistoryOpen} kind="mcp-server" itemId={app.name} onClose={() => setIsHistoryOpen(false)} onRestored={act.onRestored} />
        </>
      )}
    </Stack>
  );
}
