'use client';

import React, { useId, useState } from 'react';
import { Box, Button, Checkbox, FormControlLabel, FormGroup, Stack, Typography } from '@mui/material';
import type { FleetMachineView, FleetProblem, FleetScope } from '@/shared/types/fleet';
import { FLEET_SCOPES } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { FLEET_API } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import { SCOPE_HELP_KEYS, SCOPE_KEYS } from './fleetText';
import type { FleetActionRunner } from './useFleetAction';

export interface ScopeEditorProps {
  machine: FleetMachineView;
  actions: FleetActionRunner;
  onSaved: (text: string) => void;
}

function scopeSummary(scopes: readonly FleetScope[], t: ReturnType<typeof useI18n>['t']): string {
  if (FLEET_SCOPES.every((scope) => scopes.includes(scope))) return t('fleet.scope.all');
  if (scopes.length === 0) return t('fleet.scope.none');
  return FLEET_SCOPES.filter((scope) => scopes.includes(scope)).map((scope) => t(SCOPE_KEYS[scope])).join(', ');
}

/** "What it may do here": the scopes this FLUJO grants a linked machine, changed with `PATCH /api/fleet/links/[id]`. */
export default function ScopeEditor({ machine, actions, onSaved }: ScopeEditorProps) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState<FleetScope[] | null>(null);
  const [saved, setSaved] = useState<FleetScope[] | null>(null);
  const granted = saved ?? machine.scopesGranted;
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const titleId = useId();
  const key = `${machine.machineId}:scopes`;
  const saving = actions.isPending(key);

  const toggle = (scope: FleetScope, on: boolean) => {
    setChosen((current) => {
      const next = new Set(current ?? granted);
      if (on) next.add(scope);
      else next.delete(scope);
      return FLEET_SCOPES.filter((entry) => next.has(entry));
    });
  };

  const save = async () => {
    if (!chosen) return;
    setProblem(null);
    const result = await actions.run(key, FLEET_API.link(machine.machineId), { method: 'PATCH', body: { scopesGranted: chosen } });
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    setSaved(chosen);
    setChosen(null);
    onSaved(t('fleet.scopes.saved', { name: machine.name }));
  };

  return (
    <Box component="section" aria-labelledby={titleId} data-testid="fleet-scope-editor">
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography id={titleId} variant="subtitle2" sx={{ fontWeight: 760 }}>{t('fleet.scopes.title', { name: machine.name })}</Typography>
        {chosen === null && (
          <Button size="small" onClick={() => setChosen([...granted])} sx={{ textTransform: 'none', fontWeight: 650 }}>
            {t('fleet.scopes.change')}
          </Button>
        )}
      </Stack>
      {chosen === null ? (
        <Typography variant="body2" color="text.secondary">{scopeSummary(granted, t)}</Typography>
      ) : (
        <Stack spacing={1} sx={{ mt: 0.5 }}>
          <Typography variant="caption" color="text.secondary">{t('fleet.scopes.help')}</Typography>
          <FormGroup aria-labelledby={titleId}>
            {FLEET_SCOPES.map((scope) => (
              <FormControlLabel
                key={scope}
                control={<Checkbox size="small" checked={chosen.includes(scope)} onChange={(event) => toggle(scope, event.target.checked)} disabled={saving} />}
                sx={{ alignItems: 'flex-start', mb: 0.5, '& .MuiCheckbox-root': { mt: -0.5 } }}
                label={(
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 650 }}>{t(SCOPE_KEYS[scope])}</Typography>
                    <Typography variant="caption" color="text.secondary">{t(SCOPE_HELP_KEYS[scope])}</Typography>
                  </Box>
                )}
              />
            ))}
          </FormGroup>
          {problem && <FleetProblemAlert problem={problem} dense />}
          <Stack direction="row" spacing={1}>
            <Button size="small" variant="contained" onClick={() => { void save(); }} disabled={saving}>{t('fleet.common.save')}</Button>
            <Button size="small" onClick={() => { setChosen(null); setProblem(null); }} disabled={saving}>{t('fleet.common.cancel')}</Button>
          </Stack>
        </Stack>
      )}
    </Box>
  );
}
