'use client';

import { useEffect, useState } from 'react';
import { Switch } from '@mui/material';
import type { FleetIntroductionsView, FleetProblem } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { SettingRow } from '@/frontend/components/ui';
import { FLEET_API, fleetRequest } from './api';
import FleetProblemAlert from './FleetProblemAlert';

const TIMEOUT_MS = 20_000;

/**
 * "Introduce my machines to each other" (#1945): with it on, this FLUJO links the machines it may change settings on
 * with each other, and accepts introductions from them; off, it does neither.
 */
export default function IntroductionSetting() {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [view, setView] = useState<FleetIntroductionsView | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void fleetRequest<FleetIntroductionsView>(FLEET_API.introductions, { timeoutMs: TIMEOUT_MS }, translate.current).then((result) => {
      if (!current) return;
      if (result.ok) setView(result.data);
      else setProblem(result.problem);
    });
    return () => { current = false; };
  }, [translate]);

  const save = async (enabled: boolean) => {
    setBusy(true);
    setProblem(null);
    const result = await fleetRequest<FleetIntroductionsView>(FLEET_API.introductions, { method: 'PATCH', body: { enabled }, timeoutMs: TIMEOUT_MS }, t);
    setBusy(false);
    if (result.ok) setView(result.data);
    else setProblem(result.problem);
  };

  return (
    <div data-testid="fleet-introductions">
      <SettingRow label={t('fleet.introductions.label')} description={t('fleet.introductions.help')}>
        {({ id, descriptionId }) => (
          <Switch
            id={id}
            checked={view?.enabled ?? true}
            disabled={busy || !view}
            onChange={(event) => { void save(event.target.checked); }}
            slotProps={{ input: { 'aria-describedby': descriptionId } }}
          />
        )}
      </SettingRow>
      {problem && <FleetProblemAlert problem={problem} dense heading={view ? t('fleet.reach.notSaved') : undefined} />}
    </div>
  );
}
