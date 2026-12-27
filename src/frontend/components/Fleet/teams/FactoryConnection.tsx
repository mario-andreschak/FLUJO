'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { Alert, Stack, Switch, Typography } from '@mui/material';
import { Field, Fold, MainButton, QuietButton, Reason, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { FactoryFleetLinks, FactoryFleetSettingsView } from '@/shared/types/factoryFleets';
import SheetButtons from '../sheets/SheetButtons';
import { FACTORY_CONTROL_URL } from './useFactoryRequests';
import { reasonOf, RequestError } from '@/frontend/utils/request';

/**
 * Where the FACTORY teams are (#1817): the address, the keys to read and to change them (kept encrypted here and
 * never shown again), whose name changes carry, and for each team its AI models and its project on GitHub.
 */
export default function FactoryConnection({ fleetIds = [], onSaved }: { fleetIds?: string[]; onSaved?: () => void }) {
  const { t } = useI18n();
  const [settings, setSettings] = useState<FactoryFleetSettingsView | null>(null);
  const [isUnreadable, setIsUnreadable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [url, setUrl] = useState('');
  const [viewerToken, setViewerToken] = useState('');
  const [controlToken, setControlToken] = useState('');
  const [isRemovingControl, setIsRemovingControl] = useState(false);
  const [by, setBy] = useState('');
  const [links, setLinks] = useState<Record<string, FactoryFleetLinks>>({});
  const [result, setResult] = useState<{ isOk: boolean; message: ReactNode } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const show = (view: FactoryFleetSettingsView) => {
    setSettings(view);
    setUrl(view.url);
    setBy(view.by);
    setLinks(view.fleets);
    setViewerToken('');
    setControlToken('');
    setIsRemovingControl(false);
  };
  useEffect(() => {
    let isCurrent = true;
    void fetch(`${FACTORY_CONTROL_URL}?settings`, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const view = await response.json() as FactoryFleetSettingsView;
        if (isCurrent) show(view);
      })
      .catch(() => { if (isCurrent) setIsUnreadable(true); });
    return () => { isCurrent = false; };
  }, [attempt]);

  const save = async () => {
    setIsSaving(true);
    setResult(null);
    const failed = (reason: string) => setResult({ isOk: false, message: <Reason says={t('ultrateam.fleet.connection.failed')}>{reason}</Reason> });
    try {
      const response = await fetch(FACTORY_CONTROL_URL, {
        method: 'PUT',
        cache: 'no-store',
        headers: OWNER_ACTION_HEADERS,
        body: JSON.stringify({
          url, by, fleets: links, ...(viewerToken ? { viewerToken } : {}), ...(isRemovingControl ? { controlToken: null } : controlToken ? { controlToken } : {}),
        }),
      });
      const body = await response.json().catch(() => null) as (FactoryFleetSettingsView & { error?: { message?: string } }) | null;
      if (!response.ok || !body || body.error) {
        failed(new RequestError(body, response.status).message);
        return;
      }
      show(body);
      setResult({ isOk: true, message: t('ultrateam.fleet.connection.saved') });
      onSaved?.();
    } catch (error) {
      failed(reasonOf(error));
    } finally {
      setIsSaving(false);
    }
  };

  const linkField = (team: string, field: keyof FactoryFleetLinks, placeholder: string) => (
    <Field
      size="small"
      label={t(field === 'policy' ? 'ultrateam.fleet.connection.policy' : 'ultrateam.fleet.connection.repo', { fleet: team })}
      placeholder={placeholder}
      value={links[team]?.[field] ?? ''}
      onChange={(event) => setLinks((all) => ({ ...all, [team]: { ...all[team], [field]: event.target.value } }))}
    />
  );
  const keptKey = (isKept: boolean | undefined) => (isKept ? t('ultrateam.fleet.connection.kept') : undefined);

  return (
    <Stack component="form" data-testid="fleet-connection" spacing={2} onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Typography color="textSecondary">{t('machines.factory.about')}</Typography>
      {settings?.source === 'environment' && <Typography variant="body2" color="textSecondary">{t('ultrateam.fleet.connection.fromEnv')}</Typography>}
      <Field size="small" label={t('ultrateam.fleet.connection.url')} placeholder="http://127.0.0.1:4344/v1/fleets" value={url} onChange={(event) => setUrl(event.target.value)} />
      <Field size="small" type="password" autoComplete="off" label={t('ultrateam.fleet.connection.viewer')} help={keptKey(settings?.hasViewerToken)} value={viewerToken} onChange={(event) => setViewerToken(event.target.value)} />
      <Field size="small" type="password" autoComplete="off" label={t('ultrateam.fleet.connection.control')} help={[t('ultrateam.fleet.connection.controlHelp'), keptKey(settings?.hasControlToken)].filter(Boolean).join(' ')} value={controlToken} disabled={isRemovingControl} onChange={(event) => setControlToken(event.target.value)} />
      {settings?.hasControlToken && (
        <SettingRow label={t('ultrateam.fleet.connection.removeControl')}>
          {({ id }) => <Switch id={id} checked={isRemovingControl} onChange={(event) => setIsRemovingControl(event.target.checked)} />}
        </SettingRow>
      )}
      <Field size="small" label={t('ultrateam.fleet.connection.by')} value={by} onChange={(event) => setBy(event.target.value)} slotProps={{ htmlInput: { maxLength: 80 } }} />
      {[...new Set([...fleetIds, ...Object.keys(links)])].map((team) => (
        <Fold key={team} title={team}>
          <Stack spacing={2}>{linkField(team, 'policy', 'policy/my-models')}{linkField(team, 'repo', 'owner/repository')}</Stack>
        </Fold>
      ))}
      {isUnreadable && (
        <Alert severity="error" action={<QuietButton size="small" onClick={() => { setIsUnreadable(false); setAttempt((count) => count + 1); }}>{t('ui.tryAgain')}</QuietButton>}>
          {t('ultrateam.fleet.connection.unread')}
        </Alert>
      )}
      {result && <Alert severity={result.isOk ? 'success' : 'error'}>{result.message}</Alert>}
      <SheetButtons><MainButton type="submit" disabled={isSaving || !settings}>{t('ultrateam.fleet.save')}</MainButton></SheetButtons>
    </Stack>
  );
}
