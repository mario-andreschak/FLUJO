'use client';

import { useId, useState, type ReactNode } from 'react';
import { FormControlLabel, Stack, Switch, Typography } from '@mui/material';
import ChangeHistoryDialog from '@/frontend/components/shared/sharedEditing/ChangeHistoryDialog';
import UsedByList from '@/frontend/components/shared/UsedByList';
import { DetailsHead, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useEditLease } from '@/frontend/hooks/useEditLease';
import { shippedAppOf } from '@/frontend/utils/shippedApps';
import { missingRequiredValues } from '@/utils/mcp/values';
import { isInstalling, type AppInstallation as Installation } from '@/shared/types/mcp/appInstallation';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import type { WhereUsedRef } from '@/utils/shared/whereUsed';
import AppAbilities from './AppAbilities';
import { nameOfApp, type AppConfig, type AppState, type BrokenState } from './appFacts';
import AppForOthers from './AppForOthers';
import AppInstallation from './AppInstallation';
import AppPeople from './AppPeople';
import AppPermissions from './AppPermissions';
import AppPresets from './AppPresets';
import AppSettings from './AppSettings';
import AppSignIn from './AppSignIn';
import AppStateText from './AppStateText';
import AppTechnical from './AppTechnical';
import AppTrouble from './AppTrouble';
import AppUpdate from './AppUpdate';
import type { AppChanges, AppProblem } from './appsStore';
import InstallationNews from './InstallationNews';
import { useAppDrafts } from './useAppDrafts';
import InstalledByItself from './InstalledByItself';
import Part from './Part';
import type { ToolToTry } from './useAppAddress';
import { useAppUpdate } from './useAppUpdate';

export interface AppDetailsProps {
  app: AppConfig;
  status?: AppStatus;
  state?: AppState;
  line: string;
  usedBy?: readonly WhereUsedRef[];
  /** The tool that is open to try. */
  tool?: ToolToTry;
  /** Everything that can be done with the whole app. */
  menu: ReactNode;
  onSetup?: () => void;
  onTool: (name: string | undefined) => void;
  onSwitch: (isOn: boolean) => void;
  onChange: (changes: AppChanges) => void;
  /** Resolves to what went wrong, or to nothing. */
  onSave: (changes: AppChanges) => Promise<AppProblem | undefined>;
  onRename: (name: string) => Promise<AppProblem | undefined>;
  onRestart: () => void;
  /** FLUJO updates or installs the app. */
  onInstall: (kind: Installation['kind']) => void;
  /** Calls of the app that still run are interrupted. */
  onWaitNoLonger: (kind: Installation['kind']) => void;
  /** The person gives FLUJO the bundle file of the app again. */
  onChooseFile: () => void;
  onEndInstallation: () => void;
  /** An admin opens an app that reaches the whole computer for everybody here, or takes that back. */
  onOpenToAll: (isOpen: boolean) => void;
  onLook: () => void;
  onComputer: () => void;
  /** An older version was brought back. */
  onRestored: () => void;
}

const USES_THE_COMPUTER = new Set(['browser', 'screen']);

/** What is wrong with an app stays there while it tries again, with everything the person has open in it. */
function useTrouble(state: AppState | undefined): BrokenState | undefined {
  const [last, setLast] = useState<BrokenState>();
  const trouble = state?.kind === 'broken' ? state : state?.kind === 'starting' ? last : undefined;
  if (trouble !== last) setLast(trouble);
  return trouble;
}

/** Everything about one app. Every change is saved by itself; only what makes the app start anew has a button. */
export default function AppDetails({ app, status, state, line, usedBy, tool, menu, ...act }: AppDetailsProps) {
  const { t, formatList } = useI18n();
  const drafts = useAppDrafts();
  const titleId = useId();
  const { enabled: hasManyPeople, others } = useEditLease('mcp-server', app.name, true);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [needsClient, setNeedsClient] = useState(false);
  const [wantsForm, setWantsForm] = useState(false);
  const installation = status?.installation;
  const goesOn = installation !== undefined && isInstalling(installation);
  const updating = useAppUpdate(app, goesOn);
  const { source } = app;
  const shipped = shippedAppOf(app);
  const ownValues = missingRequiredValues(app);
  const trouble = useTrouble(state);
  const sharedValues = state?.kind === 'needsValues' ? state.names.filter(name => !ownValues.includes(name)) : [];

  return (
    <Stack component="section" aria-labelledby={titleId} spacing={2.5} sx={{ minWidth: 0, pb: 4 }}>
      <DetailsHead
        id={titleId}
        name={nameOfApp(app)}
        about={line}
        menu={menu}
        onSetup={act.onSetup}
        switcher={(
          <FormControlLabel
            label={t('apps.isOn')}
            control={<Switch data-tour="app-switch" checked={!app.disabled} onChange={event => act.onSwitch(event.target.checked)} />}
          />
        )}
      />
      {shipped && <Typography>{t(`apps.shipped.${shipped}.about`)}</Typography>}
      <div role="status">{state && <><span className="sr-only">{nameOfApp(app)}: </span><AppStateText state={state} /></>}</div>
      <div aria-live="polite">
        {others.length > 0 && (
          <Typography variant="body2" color="textSecondary">{t('ui.alsoChanging', { names: formatList(others.map(({ name }) => name)) })}</Typography>
        )}
      </div>
      {status?.people && <AppPeople app={app} people={status.people} onOpen={act.onOpenToAll} />}
      {sharedValues.length > 0 && (
        <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Typography>{t('apps.values.shared', { names: formatList(sharedValues) })}</Typography>
          <QuietButton href="/settings?section=globalEnv" sx={{ ml: -1.5 }}>{t('settings.section.globalEnv')}</QuietButton>
        </Stack>
      )}
      <AppSignIn
        app={app}
        state={state}
        authorization={status?.stdioOAuth}
        asksForMoreRights={status?.asksForMoreRights}
        onLook={act.onLook}
        onRestart={act.onRestart}
        onNeedsClient={() => setNeedsClient(true)}
      />
      {state?.kind === 'waitsForYes' && <Typography sx={{ overflowWrap: 'anywhere' }}>{t('problem.SHARED_VALUE_WAITS', state)}</Typography>}
      {trouble && <AppTrouble app={app} state={trouble} isStarting={state?.kind === 'starting'} onRestart={act.onRestart} onSave={act.onSave} />}
      <InstallationNews name={app.name} installation={installation} onInstall={() => act.onInstall('install')} onWaitNoLonger={act.onWaitNoLonger} onChooseFile={act.onChooseFile} onEnd={act.onEndInstallation} />
      {(state?.kind === 'startUnknown' || state?.kind === 'noAddress') && (
        <QuietButton changes onClick={() => setWantsForm(true)} sx={{ alignSelf: 'flex-start', ml: -1.5 }}>{t(state.kind === 'noAddress' ? 'apps.enterAddress' : 'apps.repository.myself')}</QuietButton>
      )}
      {!goesOn && !installation?.needsInstall && <AppUpdate updating={updating} onUpdate={() => act.onInstall('update')} />}
      <AppAbilities app={app} state={state} status={status} tool={tool} onTool={act.onTool} />
      {usedBy && <UsedByList refs={usedBy} title={t('apps.usedBy')} />}
      {app.installedByItself && <InstalledByItself about={app.installedByItself} />}
      <Section title={t('apps.settings')}>
        <Stack spacing={2}>
          <AppSettings app={app} onRename={act.onRename} onSave={act.onSave} />
          {source?.type === 'mcpb' && !installation?.needsFile && <Typography variant="body2" color="textSecondary">{t('apps.bundle.source', { version: source.version })}</Typography>}
          {USES_THE_COMPUTER.has(app.name) && <QuietButton onClick={act.onComputer} sx={{ alignSelf: 'flex-start', ml: -1.5 }}>{t('apps.computer')}</QuietButton>}
        </Stack>
      </Section>
      <div>
        <Part title={t('apps.may')}><AppPermissions app={app} onChange={act.onChange} /></Part>
        <Part title={t('apps.presets')}><AppPresets app={app} state={state} onChange={act.onChange} /></Part>
        <Part title={t('apps.others')}><AppForOthers app={app} onChange={act.onChange} /></Part>
        <Part title={t('apps.technical')} defaultOpen={drafts.get(app.name, 'connection') !== undefined} wanted={needsClient || wantsForm} onFold={() => { setNeedsClient(false); setWantsForm(false); }}>
          <AppTechnical app={app} needsClient={needsClient} onChange={act.onChange} onSave={act.onSave} />
        </Part>
        {updating.folder && (
          <Part title={t('apps.install')}><AppInstallation app={app} updating={updating} isInstalling={goesOn} onInstall={() => act.onInstall('install')} onChange={act.onChange} /></Part>
        )}
      </div>
      {hasManyPeople && (
        <>
          <QuietButton onClick={() => setIsHistoryOpen(true)} sx={{ alignSelf: 'flex-start', ml: -1.5 }}>{t('common.whoChangedWhat')}</QuietButton>
          <ChangeHistoryDialog open={isHistoryOpen} kind="mcp-server" itemId={app.name} onClose={() => setIsHistoryOpen(false)} onRestored={act.onRestored} />
        </>
      )}
    </Stack>
  );
}
