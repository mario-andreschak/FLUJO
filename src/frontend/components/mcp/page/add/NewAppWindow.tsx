'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import DownloadRounded from '@mui/icons-material/DownloadRounded';
import KeyRounded from '@mui/icons-material/KeyRounded';
import LinkRounded from '@mui/icons-material/LinkRounded';
import TuneRounded from '@mui/icons-material/TuneRounded';
import VerifiedUserRounded from '@mui/icons-material/VerifiedUserRounded';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import SetupWindow, { type SetupPart } from '@/frontend/components/shared/setup/SetupWindow';
import ValueRows from '@/frontend/components/shared/values/ValueRows';
import { problemOf, rowsOf, valuesOf, type ValuePlace, type ValueRow } from '@/frontend/components/shared/values/valuesInRows';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppConfig } from '../appFacts';
import { InstallCommands } from '../AppInstallation';
import AppPermissions from '../AppPermissions';
import type { AppChanges } from '../appsStore';
import { HowItRuns } from '../AppTechnical';
import ConnectionFields from '../ConnectionFields';
import { connectionChanges, connectionDraftOf, problemsOf, type ConnectionDraft } from '../connectionDraft';
import AddFailed from './AddFailed';
import type { NewApp } from './offers';
import TryFirst from './TryFirst';

/** An app a person enters by hand. It stays as it was typed until the app is added. */
export interface TypedApp {
  name: string;
  connection: ConnectionDraft;
  rows: ValueRow[];
  /** What it may do, how it is installed and when it runs. */
  more: AppChanges;
}

export const emptyApp = (): TypedApp => ({ name: '', connection: connectionDraftOf({}), rows: [], more: {} });

const placeOf = ({ way }: ConnectionDraft): ValuePlace => way === 'stdio' ? 'env' : 'headers';

function appOf({ name, connection, rows, more }: TypedApp): NewApp {
  const { _installCommand, _buildCommand, runtimeHomeMode, ...always } = more as AppChanges & Partial<Record<'_installCommand' | '_buildCommand' | 'runtimeHomeMode', string>>;
  const forPrograms = connection.way === 'stdio' ? { _installCommand, _buildCommand, runtimeHomeMode } : {};
  const known = Object.entries({ ...always, ...forPrograms }).filter(([, value]) => value !== undefined);
  return { ...Object.fromEntries(known), name: name.trim(), ...connectionChanges({}, connection), [placeOf(connection)]: valuesOf(rows) } as NewApp;
}

/** Everything about a new app, for a person who knows how it is reached. Only the first part has to be filled in. */
export default function NewAppWindow({ typed, onType, onAdd, onClose }: {
  typed: TypedApp;
  onType: (typed: TypedApp) => void;
  onAdd: (app: NewApp) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [isAsked, setIsAsked] = useState(false);
  const adding = useDoing();
  const { name, connection, rows, more } = typed;
  const place = placeOf(connection);
  const problems = problemsOf(connection);
  const app = appOf(typed) as AppConfig;
  const change = (changes: AppChanges) => onType({ ...typed, more: { ...more, ...changes } });

  const missingIn = () => !name.trim() || problems.length ? 'connection' : rows.some(row => problemOf(rows, row, place)) ? 'values' : undefined;
  const missing = missingIn();
  const ready = () => {
    setIsAsked(true);
    return missing ? undefined : appOf(typed);
  };

  const parts: SetupPart[] = [
    {
      key: 'connection',
      label: t('apps.new.connection'),
      icon: <LinkRounded />,
      content: (
        <Stack spacing={2}>
          <Field autoFocus name="name" label={t('apps.name')} error={isAsked && !name.trim() && t('apps.name.missing')} value={name} onChange={event => onType({ ...typed, name: event.target.value })} />
          <ConnectionFields
            draft={connection}
            problems={isAsked ? problems : []}
            onChange={changes => {
              const next = { ...connection, ...changes };
              const values = placeOf(next) === place ? rows : rowsOf(valuesOf(rows), placeOf(next));
              onType({ ...typed, connection: next, rows: values });
            }}
          />
        </Stack>
      ),
    },
    {
      key: 'values',
      label: t('apps.new.values'),
      icon: <KeyRounded />,
      content: (
        <Stack spacing={2}>
          <Typography color="textSecondary">{t(place === 'env' ? 'apps.new.values.about' : 'apps.new.headers.about')}</Typography>
          <ValueRows rows={rows} place={place} onChange={next => onType({ ...typed, rows: next })} />
        </Stack>
      ),
    },
    { key: 'may', label: t('apps.may'), icon: <VerifiedUserRounded />, content: <Stack spacing={2}><AppPermissions app={app} onChange={change} /></Stack> },
    ...(connection.way === 'stdio' ? [{
      key: 'install',
      label: t('apps.new.install'),
      icon: <DownloadRounded />,
      content: (
        <Stack spacing={2}>
          <Typography color="textSecondary">{t('apps.new.install.about')}</Typography>
          <InstallCommands app={app} onChange={change} />
        </Stack>
      ),
    }] : []),
    { key: 'more', label: t('apps.new.more'), icon: <TuneRounded />, content: <Stack spacing={2}><HowItRuns app={app} onChange={change} /></Stack> },
  ];

  return (
    <SetupWindow
      title={t('apps.new')}
      parts={parts}
      note={(
        <>
          <TryFirst configOf={ready} />
          <AddFailed reason={adding.failed} />
        </>
      )}
      finish={{
        label: t('common.add'),
        isNew: true,
        isBusy: adding.isBusy,
        missing: missing && t(missing === 'connection' ? 'apps.new.connection.missing' : 'apps.new.values.missing'),
        onFinish: () => {
          const complete = ready();
          if (complete) void adding.run(() => onAdd(complete));
          return missing;
        },
      }}
      onClose={onClose}
    />
  );
}
