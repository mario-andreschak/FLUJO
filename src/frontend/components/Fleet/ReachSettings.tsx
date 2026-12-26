'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Box, Button, List, RadioGroup, Stack, Switch, Typography } from '@mui/material';
import { Field, Fold, ItemRow, Section, SettingRow, StatusLabel, type StatusState } from '@/frontend/components/ui';
import type { FleetAddressKind, FleetProblem, FleetReachPartState, FleetReachPatch, FleetReachView } from '@/shared/types/fleet';
import CopyBlock from '@/frontend/components/shared/CopyBlock';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { FLEET_API, fleetRequest, type FleetResult } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import Choice from './sheets/Choice';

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
const STATES: Record<Exclude<FleetReachPartState, 'off'>, StatusState> = {
  starting: 'working', on: 'done', restarting: 'working', 'not-installed': 'needs-you', 'signed-out': 'needs-you', failed: 'failed',
};

interface PartProps {
  label: string;
  help: string;
  checked: boolean;
  busy: boolean;
  state: FleetReachPartState;
  problem?: FleetProblem;
  onToggle: (on: boolean) => void;
  children?: ReactNode;
  testId: string;
}

function ReachPart({ label, help, checked, busy, state, problem, onToggle, children, testId }: PartProps) {
  const { t } = useI18n();
  return (
    <Box data-testid={testId} sx={{ borderTop: 1, borderColor: 'divider', pb: 1.5 }}>
      <SettingRow label={label} description={help}>
        {({ id, descriptionId }) => (
          <Switch id={id} checked={checked} disabled={busy} onChange={(event) => onToggle(event.target.checked)} slotProps={{ input: { 'aria-describedby': descriptionId } }} />
        )}
      </SettingRow>
      <Stack spacing={1}>
        {state !== 'off' && <div data-reach-state={state}><StatusLabel state={STATES[state]} label={t(STATE_KEYS[state])} /></div>}
        {problem && <FleetProblemAlert problem={problem} dense severity={state === 'not-installed' || state === 'signed-out' ? 'warning' : undefined} />}
        {children}
      </Stack>
    </Box>
  );
}

async function readReach(translate: Parameters<typeof fleetRequest>[2]): Promise<FleetResult<FleetReachView>> {
  return fleetRequest<FleetReachView>(FLEET_API.reach, { timeoutMs: 20_000 }, translate);
}

const addressForContainer = (port = 4210) => `    ports:
      - "${port}:${port}"
    environment:
      FLUJO_FLEET_PUBLIC_URL: "http://192.168.1.20:${port}"`;

/** "How other machines reach this computer": the home-network listener, Tailscale and a Cloudflare tunnel, with their live state. */
export default function ReachSettings({ onShown }: { onShown?: () => void }) {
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
    if (busy || document.visibilityState === 'hidden' || reading.current > 0) return;
    void read();
  }, REFRESH_MS);

  const isShown = view !== null;
  const shown = useLatest(onShown);
  useEffect(() => { if (isShown) shown.current?.(); }, [isShown, shown]);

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
    return readProblem
      ? <FleetProblemAlert problem={readProblem} dense onRetry={() => { void read(); }} />
      : <Typography color="textSecondary" role="status">{t('fleet.reach.loading')}</Typography>;
  }

  const { settings, listener, tailscale, cloudflare } = view;
  const { mode } = settings.cloudflare;
  const hostnameValue = hostname ?? settings.cloudflare.hostname ?? '';
  const programValue = program ?? settings.cloudflare.program ?? '';
  const isWithoutKeys = !settings.network && view.addresses.some(({ kind }) => kind === 'network') && !view.addresses.some(({ address }) => address.startsWith('https:'));
  const isChanged = hostnameValue !== (settings.cloudflare.hostname ?? '') || token !== '' || programValue !== (settings.cloudflare.program ?? '');

  return (
    <Stack data-testid="fleet-reach" spacing={1.5}>
      <Typography color="textSecondary">{t('fleet.reach.intro')}</Typography>
      {saveProblem && <FleetProblemAlert problem={saveProblem} dense heading={t('fleet.reach.notSaved')} />}
      {readProblem && <FleetProblemAlert problem={readProblem} dense severity="warning" onRetry={() => { void read(); }} />}
      <div>
        <ReachPart
          testId="fleet-reach-network"
          label={t('fleet.reach.network.label')}
          help={t('fleet.reach.network.help')}
          checked={settings.network}
          busy={busy}
          state={settings.network ? listener.state : 'off'}
          problem={settings.network ? listener.problem : undefined}
          onToggle={(on) => { void save({ network: on }); }}
        >
          {view.isInsideContainer && (
            <Alert severity="info" data-testid="fleet-reach-container">
              {t('fleet.reach.container')}
              <CopyBlock text={addressForContainer(listener.port)} />
            </Alert>
          )}
        </ReachPart>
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
          {cloudflare.restarts > 0 && <Typography variant="body2" color="textSecondary">{t('fleet.reach.restarts', { count: cloudflare.restarts })}</Typography>}
          <Fold title={t('machines.reach.tunnel')}>
            <Stack
              component="form"
              spacing={2}
              onSubmit={(event) => {
                event.preventDefault();
                void save({ cloudflare: { hostname: hostnameValue, program: programValue, ...(token ? { token } : {}) } }, true);
              }}
            >
              <RadioGroup
                aria-label={t('machines.reach.tunnel')}
                value={mode}
                onChange={(event) => { void save({ cloudflare: { mode: event.target.value === 'named' ? 'named' : 'quick' } }); }}
              >
                <Choice value="quick" disabled={busy} label={t('fleet.reach.cloudflare.quick')} lines={[t('fleet.reach.cloudflare.quickNote')]} />
                <Choice value="named" disabled={busy} label={t('fleet.reach.cloudflare.named')} lines={[t('fleet.reach.cloudflare.namedHelp', { port: listener.port ?? 4210 })]} />
              </RadioGroup>
              {mode === 'named' && (
                <>
                  <Field label={t('fleet.reach.cloudflare.hostname')} value={hostnameValue} onChange={(event) => setHostname(event.target.value)} placeholder="flujo.example.com" />
                  <Field
                    type="password"
                    autoComplete="off"
                    label={t('fleet.reach.cloudflare.token')}
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                    help={settings.cloudflare.tokenSaved ? t('fleet.reach.cloudflare.tokenSaved') : undefined}
                  />
                </>
              )}
              <Field label={t('fleet.reach.cloudflare.program')} value={programValue} onChange={(event) => setProgram(event.target.value)} placeholder="cloudflared" />
              <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
                <Button type="submit" variant="outlined" color="inherit" disabled={busy || !isChanged}>{t('fleet.reach.save')}</Button>
                <Typography variant="body2" color="textSecondary" role="status">{notice}</Typography>
              </Stack>
            </Stack>
          </Fold>
        </ReachPart>
      </div>
      <Section title={t('fleet.reach.addresses')}>
        {view.addresses.length === 0
          ? <Typography color="textSecondary">{t('fleet.reach.noAddresses')}</Typography>
          : (
            <List disablePadding sx={{ mx: -1 }} data-testid="fleet-reach-addresses">
              {view.addresses.map(({ address, kind }) => (
                <li key={address}>
                  <ItemRow primary={address} secondary={[t(KIND_KEYS[kind]), kind === 'network' && address.startsWith('https:') && t('fleet.address.encrypted')].filter(Boolean).join(' · ')} />
                </li>
              ))}
            </List>
          )}
        {isWithoutKeys && <Alert severity="info" sx={{ my: 1 }}>{t('fleet.reach.withoutKeys')}</Alert>}
        {listener.port && listener.state === 'on' && <Typography variant="body2" color="textSecondary">{t('fleet.reach.listener', { port: listener.port })}</Typography>}
        {view.pendingNotices > 0 && <Typography variant="body2" color="textSecondary">{tp('fleet.reach.pending', view.pendingNotices)}</Typography>}
        {view.noticeProblem && view.pendingNotices > 0 && <FleetProblemAlert problem={view.noticeProblem} dense severity="warning" />}
      </Section>
    </Stack>
  );
}
