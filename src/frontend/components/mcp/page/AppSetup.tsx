'use client';

import BuildRounded from '@mui/icons-material/BuildRounded';
import DataObjectRounded from '@mui/icons-material/DataObjectRounded';
import DownloadRounded from '@mui/icons-material/DownloadRounded';
import KeyRounded from '@mui/icons-material/KeyRounded';
import LinkRounded from '@mui/icons-material/LinkRounded';
import PlaylistAddCheckRounded from '@mui/icons-material/PlaylistAddCheckRounded';
import ShareRounded from '@mui/icons-material/ShareRounded';
import VerifiedUserRounded from '@mui/icons-material/VerifiedUserRounded';
import { Stack } from '@mui/material';
import mapValues from 'lodash/mapValues';
import type { ReactNode } from 'react';
import OtherFields from '@/frontend/components/shared/setup/OtherFields';
import SetupWindow, { type SetupPart } from '@/frontend/components/shared/setup/SetupWindow';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isInstalling } from '@/shared/types/mcp/appInstallation';
import AppAbilities from './AppAbilities';
import type { AppDetailsProps } from './AppDetails';
import { nameOfApp } from './appFacts';
import { appFields } from './appFields';
import AppForOthers from './AppForOthers';
import AppInstallation from './AppInstallation';
import AppPermissions from './AppPermissions';
import AppPresets from './AppPresets';
import AppSettings from './AppSettings';
import AppTechnical from './AppTechnical';
import type { AppChanges } from './appsStore';
import { useAppUpdate } from './useAppUpdate';

const Stacked = ({ children }: { children: ReactNode }) => <Stack spacing={2}>{children}</Stack>;

/** Everything about one app on one page. */
export default function AppSetup({ app, state, status, tool, note, onTool, onChange, onSave, onRename, onInstall, onClose }: Pick<
  AppDetailsProps, 'app' | 'state' | 'status' | 'tool' | 'onTool' | 'onChange' | 'onSave' | 'onRename' | 'onInstall'
> & { note?: ReactNode; onClose: () => void }) {
  const { t } = useI18n();
  const goesOn = status?.installation !== undefined && isInstalling(status.installation);
  const updating = useAppUpdate(app, goesOn);
  const parts: SetupPart[] = [
    { key: 'settings', label: t('apps.settings'), icon: <KeyRounded />, content: <AppSettings app={app} onRename={onRename} onSave={onSave} /> },
    { key: 'tools', label: t('setup.app.tools'), icon: <BuildRounded />, content: <AppAbilities isWhole app={app} state={state} status={status} tool={tool} onTool={onTool} /> },
    { key: 'may', label: t('apps.may'), icon: <VerifiedUserRounded />, content: <Stacked><AppPermissions app={app} onChange={onChange} /></Stacked> },
    { key: 'presets', label: t('apps.presets'), icon: <PlaylistAddCheckRounded />, content: <Stacked><AppPresets app={app} state={state} onChange={onChange} /></Stacked> },
    { key: 'others', label: t('apps.others'), icon: <ShareRounded />, content: <Stacked><AppForOthers app={app} onChange={onChange} /></Stacked> },
    { key: 'technical', label: t('apps.technical'), icon: <LinkRounded />, content: <Stacked><AppTechnical app={app} needsClient={false} onChange={onChange} onSave={onSave} /></Stacked> },
    ...(updating.folder ? [{
      key: 'install',
      label: t('apps.install'),
      icon: <DownloadRounded />,
      content: <Stacked><AppInstallation app={app} updating={updating} isInstalling={goesOn} onInstall={() => onInstall('install')} onChange={onChange} /></Stacked>,
    }] : []),
    {
      key: 'other',
      label: t('setup.other'),
      icon: <DataObjectRounded />,
      content: <OtherFields saved={app} places={appFields(app.transport)} onChange={changes => onChange(mapValues(changes, value => value ?? null) as AppChanges)} />,
    },
  ];
  return <SetupWindow title={nameOfApp(app)} parts={parts} note={note} onClose={onClose} />;
}
