'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, FormControlLabel, Radio, RadioGroup, Stack, Switch, TextField, Typography,
} from '@mui/material';
import type { FleetAddressKind, FleetProblem, FleetReachPartState, FleetReachPatch, FleetReachView } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { FLEET_API, fleetRequest, type FleetResult } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import { pageHidden } from './visibility';

const REFRESH_MS = 5_000;
const SAVE_TIMEOUT_MS = 90_000;

const STATE_KEYS: Record<FleetReachPartState, TranslationKey> = {
  off: 'fleet.reach.state.off',
  starting: 'fleet.reach.state.starting',
  on: 'fleet.reach.state.on',
  restarting: 'fleet.reach.state.restarting',
  'not-installed': 'fleet.reach.state.notInstalled',
  'signed-out': 'fleet.reach.state.signedOut',
  failed: 'fleet.reach.state.failed',
};
const KIND_KEYS: Record<FleetAddressKind, TranslationKey> = {
  public: 'fleet.reach.kind.public',
  tailnet: 'fleet.reach.kind.tailnet',
  network: 'fleet.reach.kind.network',
  loopback: 'fleet.reach.kind.loopback',
};
const STATE_COLORS: Record<FleetReachPartState, 'default' | 'success' | 'warning' | 'error' | 'info'> = {
  off: 'default', starting: 'info', on: 'success', restarting: 'warning', 'not-installed': 'warning', 'signed-out': 'warning', failed: 'error',
};

function StateChip({ state }: { state: FleetReachPartState }) {
  const { t } = useI18n();
  return <Chip size="small" variant="outlined" color={STATE_COLORS[state]} label={t(STATE_KEYS[state])} data-reach-state={state} />;
}

interface PartProps {
  label: string;
  help: string;
  checked: boolean;
  busy: boolean;
  state: FleetReachPartState;
  problem?: FleetProblem;
  onToggle: (on: boolean) => void;
  children?: React.ReactNode;
  testId: string;
}

function ReachPart({ label, help, checked, busy, state, problem, onToggle, children, testId }: PartProps) {
  return (
    <Box data-testid={testId} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, px: 1.5, py: 1 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <FormControlLabel
          control={<Switch checked={checked} disabled={busy} onChange={(event) => onToggle(event.target.checked)} />}
          label={<Typography variant="body2" sx={{ fontWeight: 650 }}>{label}</Typography>}
        />
        {(checked || state !== 'off') && <StateChip state={state} />}
      </Stack>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: children || problem ? 1 : 0 }}>{help}</Typography>
      {children}
      {problem && <Box sx={{ mt: 1 }}><FleetProblemAlert problem={problem} dense severity={state === 'not-installed' || state === 'signed-out' ? 'warning' : undefined} /></Box>}
    </Box>
  );
}

async function readReach(translate: Parameters<typeof fleetRequest>[2]): Promise<FleetResult<FleetReachView>> {
  return fleetRequest<FleetReachView>(FLEET_API.reach, { timeoutMs: 20_000 }, translate);
}

/** "How other FLUJOs reach this one": the home-network listener, Tailscale and a Cloudflare tunnel, with their live state. */
export default function ReachSettings() {
  const { t, tp } = useI18n();
  const translate = useLatest(t);
  const [view, setView] = useState<FleetReachView | null>(null);
  const [readProblem, setReadProblem] = useState<FleetProblem | null>(null);
  const [saveProblem, setSaveProblem] = useState<FleetProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const reading = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [hostname, setHostname] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [program, setProgram] = useState<string | null>(null);

  const read = useCallback(async (isCurrent: () => boolean = () => true) => {
    reading.current += 1;
    try {
      const result = await readReach(translate.current);
      if (!isCurrent()) return;
      if (result.ok) {
        setView(result.data);
        setReadProblem(null);
      } else {
        setReadProblem(result.problem);
      }
    } finally {
      reading.current -= 1;
    }
  }, [translate]);

  useEffect(() => {
    let current = true;
    void read(() => current);
    return () => { current = false; };
  }, [read]);

  useInterval(() => {
    if (busy || pageHidden() || reading.current > 0) return;
    void read();
  }, REFRESH_MS);

  const save = async (patch: FleetReachPatch, savedNotice = false) => {
    setBusy(true);
    setNotice(null);
    setSaveProblem(null);
    const result = await fleetRequest<FleetReachView>(FLEET_API.reach, { method: 'PATCH', body: patch, timeoutMs: SAVE_TIMEOUT_MS }, t);
    setBusy(false);
    if (!result.ok) {
      setSaveProblem(result.problem);
      return;
    }
    setView(result.data);
    if (savedNotice) {
      setNotice(t('fleet.reach.saved'));
      setToken('');
    }
  };

  if (!view) {
    return (
      <Box data-testid="fleet-reach">
        <Typography variant="subtitle2" sx={{ fontWeight: 760, mb: 0.5 }}>{t('fleet.reach.title')}</Typography>
        {readProblem
          ? <FleetProblemAlert problem={readProblem} dense onRetry={() => { void read(); }} />
          : <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}><CircularProgress size={16} /><Typography variant="body2" color="text.secondary">{t('fleet.reach.loading')}</Typography></Stack>}
      </Box>
    );
  }

  const { settings, listener, tailscale, cloudflare } = view;
  const hostnameValue = hostname ?? settings.cloudflare.hostname ?? '';
  const programValue = program ?? settings.cloudflare.program ?? '';
  const port = listener.port ?? 4210;
  const cloudflareChanged = hostnameValue !== (settings.cloudflare.hostname ?? '') || token !== '' || programValue !== (settings.cloudflare.program ?? '');

  return (
    <Box data-testid="fleet-reach">
      <Typography variant="subtitle2" sx={{ fontWeight: 760 }}>{t('fleet.reach.title')}</Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>{t('fleet.reach.intro')}</Typography>
      <Stack spacing={1}>
        {saveProblem && <FleetProblemAlert problem={saveProblem} dense heading={t('fleet.reach.notSaved')} />}
        {readProblem && <FleetProblemAlert problem={readProblem} dense severity="warning" onRetry={() => { void read(); }} />}
        <ReachPart
          testId="fleet-reach-network"
          label={t('fleet.reach.network.label')}
          help={t('fleet.reach.network.help')}
          checked={settings.network}
          busy={busy}
          state={settings.network ? listener.state : 'off'}
          problem={settings.network ? listener.problem : undefined}
          onToggle={(on) => { void save({ network: on }); }}
        />
        <ReachPart
          testId="fleet-reach-tailscale"
          label={t('fleet.reach.tailscale.label')}
          help={t('fleet.reach.tailscale.help')}
          checked={settings.tailscale}
          busy={busy}
          state={tailscale.state}
          problem={tailscale.problem}
          onToggle={(on) => { void save({ tailscale: on }); }}
        />
        <ReachPart
          testId="fleet-reach-cloudflare"
          label={t('fleet.reach.cloudflare.label')}
          help={t('fleet.reach.cloudflare.help')}
          checked={settings.cloudflare.enabled}
          busy={busy}
          state={cloudflare.state}
          problem={cloudflare.problem}
          onToggle={(on) => { void save({ cloudflare: { enabled: on } }); }}
        >
          <RadioGroup
            row
            value={settings.cloudflare.mode}
            onChange={(event) => { void save({ cloudflare: { mode: event.target.value === 'named' ? 'named' : 'quick' } }); }}
          >
            <FormControlLabel value="quick" control={<Radio size="small" disabled={busy} />} label={<Typography variant="body2">{t('fleet.reach.cloudflare.quick')}</Typography>} />
            <FormControlLabel value="named" control={<Radio size="small" disabled={busy} />} label={<Typography variant="body2">{t('fleet.reach.cloudflare.named')}</Typography>} />
          </RadioGroup>
          {settings.cloudflare.mode === 'quick'
            ? <Alert severity="info" variant="outlined" sx={{ py: 0.25, mb: 1 }}><Typography variant="caption">{t('fleet.reach.cloudflare.quickNote')}</Typography></Alert>
            : <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>{t('fleet.reach.cloudflare.namedHelp', { port })}</Typography>}
          <Stack spacing={1} component="form" onSubmit={(event) => {
            event.preventDefault();
            void save({ cloudflare: { hostname: hostnameValue, program: programValue, ...(token ? { token } : {}) } }, true);
          }}>
            {settings.cloudflare.mode === 'named' && (
              <>
                <TextField size="small" label={t('fleet.reach.cloudflare.hostname')} value={hostnameValue} onChange={(event) => setHostname(event.target.value)} placeholder="flujo.example.com" />
                <TextField
                  size="small"
                  type="password"
                  autoComplete="off"
                  label={t('fleet.reach.cloudflare.token')}
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  helperText={settings.cloudflare.tokenSaved ? t('fleet.reach.cloudflare.tokenSaved') : undefined}
                />
              </>
            )}
            <TextField size="small" label={t('fleet.reach.cloudflare.program')} value={programValue} onChange={(event) => setProgram(event.target.value)} placeholder="cloudflared" />
            <Box>
              <Button type="submit" size="small" variant="outlined" disabled={busy || !cloudflareChanged}>{t('fleet.reach.save')}</Button>
            </Box>
          </Stack>
          {cloudflare.restarts > 0 && <Typography variant="caption" color="text.secondary">{t('fleet.reach.restarts', { count: cloudflare.restarts })}</Typography>}
        </ReachPart>
        {notice && <Alert severity="success" variant="outlined" sx={{ py: 0.25 }}>{notice}</Alert>}
        {listener.port && listener.state === 'on' && <Typography variant="caption" color="text.secondary">{t('fleet.reach.listener', { port: listener.port })}</Typography>}
        <Box>
          <Typography variant="body2" sx={{ fontWeight: 650 }}>{t('fleet.reach.addresses')}</Typography>
          {view.addresses.length === 0
            ? <Typography variant="caption" color="text.secondary">{t('fleet.reach.noAddresses')}</Typography>
            : (
              <Box component="ul" sx={{ m: 0, pl: 2.5 }} data-testid="fleet-reach-addresses">
                {view.addresses.map((entry) => (
                  <li key={entry.address}>
                    <Typography variant="caption" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>{entry.address}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {' · '}{t(KIND_KEYS[entry.kind])}{entry.kind === 'network' && entry.address.startsWith('https:') && ` · ${t('fleet.address.encrypted')}`}
                    </Typography>
                  </li>
                ))}
              </Box>
            )}
        </Box>
        {view.pendingNotices > 0 && <Typography variant="caption" color="text.secondary">{tp('fleet.reach.pending', view.pendingNotices)}</Typography>}
        {view.noticeProblem && view.pendingNotices > 0 && <FleetProblemAlert problem={view.noticeProblem} dense severity="warning" />}
      </Stack>
    </Box>
  );
}
