'use client';

import React, { useEffect, useState } from 'react';
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, ButtonBase, CircularProgress, FormControl, InputLabel, List, ListItem, ListItemIcon,
  ListItemText, MenuItem, Select, Stack, TextField, Typography,
} from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import CheckCircleRounded from '@mui/icons-material/CheckCircleRounded';
import ErrorOutlineRounded from '@mui/icons-material/ErrorOutlineRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import RadioButtonUncheckedRounded from '@mui/icons-material/RadioButtonUncheckedRounded';
import RocketLaunchRounded from '@mui/icons-material/RocketLaunchRounded';
import type {
  FleetCopyItem, FleetCreateMachineRequest, FleetMachineSize, FleetPowerMode, FleetProblem, FleetProvider, FleetProviderAccountView,
} from '@/shared/types/fleet';
import { FLEET_PROVIDERS } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { CREATE_TIMEOUT_MS, FLEET_API } from './api';
import AccountForm from './AccountForm';
import type { JoinedMachine } from './Celebration';
import CopyPicker, { useLocalItems } from './CopyPicker';
import FleetProblemAlert from './FleetProblemAlert';
import KindLogo from './KindLogo';
import { PowerOptions, SizeOptions } from './MachineDialogs';
import {
  applyCreationView, applyStepEvent, defaultSize, FALLBACK_SIZES, NO_PROGRESS, sameSize, stepStatuses, type CreationProgress, type StepStatus,
} from './cloudSteps';
import { formatSize, PROVIDER_NAMES } from './fleetText';
import { PROVIDER_INFO } from './providers';
import { CREATION_STEPS, type CreateMachineAnswer, type CreationStep } from './routeShapes';
import { useMachinesInfo } from './useMachinesInfo';
import type { FleetActionRunner } from './useFleetAction';
import type { FleetEventListener } from './useFleetOverview';
import { GROUP_COLORS } from './visuals';

export interface CloudPaneProps {
  accounts: FleetProviderAccountView[];
  actions: FleetActionRunner;
  subscribe: (listener: FleetEventListener) => () => void;
  onAccountsChanged: () => void;
  onLinked: (joined: JoinedMachine) => void;
}

/** How often the page asks how far a creation got, so progress shows even when the live stream is down. */
const PROGRESS_POLL_MS = 4_000;

export const STEP_LABELS: Record<CreationStep, TranslationKey> = {
  prepare: 'fleet.cloud.step.prepare',
  create: 'fleet.cloud.step.create',
  boot: 'fleet.cloud.step.boot',
  link: 'fleet.cloud.step.link',
  copy: 'fleet.cloud.step.copy',
  done: 'fleet.cloud.step.done',
};

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'running') return <CircularProgress size={16} thickness={5} />;
  if (status === 'done') return <CheckCircleRounded color="success" fontSize="small" />;
  if (status === 'failed') return <ErrorOutlineRounded color="error" fontSize="small" />;
  return <RadioButtonUncheckedRounded fontSize="small" sx={{ color: 'text.disabled' }} />;
}

function StepList({ progress, withCopy }: { progress: CreationProgress; withCopy: boolean }) {
  const { t } = useI18n();
  const statuses = stepStatuses(progress);
  const steps = CREATION_STEPS.filter((step) => withCopy || step !== 'copy');
  return (
    <List dense aria-label={t('fleet.cloud.steps')} aria-live="polite" sx={{ py: 0 }}>
      {steps.map((step) => {
        const status = statuses[step];
        const current = status === 'running' || status === 'failed';
        return (
          <ListItem key={step} disableGutters sx={{ alignItems: 'flex-start' }}>
            <ListItemIcon sx={{ minWidth: 32, mt: 0.4 }}><StepIcon status={status} /></ListItemIcon>
            <ListItemText
              primary={t(STEP_LABELS[step])}
              secondary={current && progress.text ? progress.text : undefined}
              slotProps={{
                primary: { sx: { fontWeight: current ? 750 : 500, color: status === 'failed' ? 'error.main' : status === 'waiting' ? 'text.secondary' : 'text.primary' } },
              }}
            />
          </ListItem>
        );
      })}
    </List>
  );
}

/** Starts a new FLUJO with a cloud provider: pick where, link the account if needed, choose size and power, go. */
export default function CloudPane({ accounts, actions, subscribe, onAccountsChanged, onLinked }: CloudPaneProps) {
  const { t, formatNumber } = useI18n();
  const theme = useTheme();
  const [provider, setProvider] = useState<FleetProvider | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [size, setSize] = useState<FleetMachineSize | null>(null);
  const [region, setRegion] = useState('');
  const [power, setPower] = useState<{ power: FleetPowerMode; idleMinutes: number }>({ power: 'sleep-when-idle', idleMinutes: 15 });
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyItems, setCopyItems] = useState<FleetCopyItem[]>([]);
  const [withSecrets, setWithSecrets] = useState(true);
  const [creation, setCreation] = useState<{ creationId: string; name: string; withCopy: boolean; provider: FleetProvider; size: FleetMachineSize } | null>(null);
  const [progress, setProgress] = useState<CreationProgress>(NO_PROGRESS);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const following = Boolean(creation) && !progress.done && !progress.failed;
  const machines = useMachinesInfo(true, following ? PROGRESS_POLL_MS : null);
  const local = useLocalItems(copyOpen);
  const sending = actions.isPending('create');
  const working = sending || following;
  const creationId = creation?.creationId ?? null;

  useEffect(() => {
    if (!creationId) return undefined;
    return subscribe((event) => setProgress((current) => applyStepEvent(current, event, creationId)));
  }, [creationId, subscribe]);

  const view = creationId ? machines.info?.creations.find((entry) => entry.creationId === creationId) : undefined;
  const shown = applyCreationView(progress, view);
  const joinedId = shown.done ? shown.machineId : undefined;

  useEffect(() => {
    if (joinedId && creation) onLinked({ machineId: joinedId, name: creation.name });
  }, [joinedId, creation, onLinked]);

  const offered = provider ? machines.info?.sizes[provider] ?? [] : [];
  const sizes = offered.length ? offered : FALLBACK_SIZES;
  const providerAccounts = provider ? accounts.filter((account) => account.provider === provider) : [];
  const usable = providerAccounts.filter((account) => account.status !== 'invalid');
  const account = usable.find((entry) => entry.accountId === accountId) ?? usable[0] ?? null;
  const chosenSize = size ?? defaultSize(sizes);
  const defaultName = provider ? t('fleet.cloud.defaultName', { provider: PROVIDER_NAMES[provider] }) : '';
  const money = (amount: number) => formatNumber(amount, { style: 'currency', currency: 'USD', maximumFractionDigits: amount < 1 ? 3 : 2 });
  const others = (machines.info?.creations ?? []).filter((entry) => entry.creationId !== creationId && entry.state === 'running');
  const hourly = sizes.find((preset) => chosenSize && sameSize(preset.size, chosenSize))?.cost?.perHourUsd;

  const pick = (next: FleetProvider) => {
    setProvider(next);
    setAccountId(null);
    setSize(null);
    setProblem(null);
  };

  const start = async () => {
    if (!provider || !account || !chosenSize) return;
    const machineName = name.trim() || defaultName;
    setProblem(null);
    setProgress(NO_PROGRESS);
    setCreation(null);
    const body: FleetCreateMachineRequest = {
      provider,
      accountId: account.accountId,
      name: machineName,
      size: chosenSize,
      region: region.trim() || undefined,
      power: power.power,
      idleMinutes: power.power === 'sleep-when-idle' ? power.idleMinutes : undefined,
      copy: copyItems.length ? { items: copyItems, withSecrets } : undefined,
    };
    const result = await actions.run<CreateMachineAnswer>('create', FLEET_API.machines, { method: 'POST', body, timeoutMs: CREATE_TIMEOUT_MS });
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    if (result.data?.creationId) {
      setCreation({ creationId: result.data.creationId, name: machineName, withCopy: copyItems.length > 0, provider, size: chosenSize });
    }
  };

  if (creation) {
    return (
      <Stack spacing={2.25} data-testid="fleet-cloud-pane">
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
          <KindLogo kind={creation.provider} size={44} />
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="h6" component="h3" sx={{ fontWeight: 780, lineHeight: 1.25, overflowWrap: 'anywhere' }}>
              {t('fleet.cloud.making', { name: creation.name, provider: PROVIDER_NAMES[creation.provider] })}
            </Typography>
            <Typography variant="body2" color="text.secondary">{formatSize(creation.size, t)}</Typography>
          </Box>
        </Stack>
        <Box sx={{ border: 1, borderColor: alpha(theme.palette.primary.main, 0.4), borderRadius: 3, px: 2, py: 1 }}>
          <StepList progress={shown} withCopy={creation.withCopy} />
          {following && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', pb: 1 }}>{t('fleet.cloud.canClose')}</Typography>}
        </Box>
        {shown.problem && <FleetProblemAlert problem={shown.problem} onRetry={() => { void start(); }} retrying={sending} />}
        {shown.failed && (
          <Stack direction="row" sx={{ justifyContent: 'flex-end' }}>
            <Button onClick={() => { setCreation(null); setProgress(NO_PROGRESS); }} sx={{ fontWeight: 700 }}>{t('fleet.cloud.changeSettings')}</Button>
          </Stack>
        )}
      </Stack>
    );
  }

  return (
    <Stack spacing={2.25} data-testid="fleet-cloud-pane">
      <Typography variant="body1" color="text.secondary">{t('fleet.cloud.intro')}</Typography>
      {others.length > 0 && (
        <Alert severity="info" variant="outlined" sx={{ borderRadius: 2.5 }}>
          {others.map((entry) => t('fleet.cloud.alreadyMaking', { name: entry.name ?? '', step: t(STEP_LABELS[entry.step]) })).join(' ')}
        </Alert>
      )}
      <Box role="radiogroup" aria-label={t('fleet.cloud.where')} sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' }, gap: 1.25 }}>
        {FLEET_PROVIDERS.map((entry) => {
          const selected = provider === entry;
          const linked = accounts.some((item) => item.provider === entry && item.status === 'linked');
          const broken = !linked && accounts.some((item) => item.provider === entry && item.status === 'invalid');
          const color = GROUP_COLORS[entry];
          return (
            <ButtonBase
              key={entry}
              role="radio"
              aria-checked={selected}
              aria-label={PROVIDER_NAMES[entry]}
              disabled={working}
              onClick={() => pick(entry)}
              sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                textAlign: 'left',
                gap: 0.75,
                p: 1.5,
                borderRadius: 3,
                border: '1.5px solid',
                borderColor: selected ? color : 'divider',
                background: selected ? `linear-gradient(160deg, ${alpha(color, 0.2)}, ${alpha(color, 0.04)})` : 'transparent',
                boxShadow: selected ? `0 8px 24px ${alpha(color, 0.25)}` : 'none',
                transition: 'all 160ms ease',
                '&:hover': { borderColor: color, transform: 'translateY(-1px)' },
              }}
            >
              <KindLogo kind={entry} size={40} />
              <Typography variant="subtitle1" sx={{ fontWeight: 780, lineHeight: 1.2 }}>{PROVIDER_NAMES[entry]}</Typography>
              <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.35 }}>{t(PROVIDER_INFO[entry].blurb)}</Typography>
              <Typography variant="caption" sx={{ fontWeight: 700, color: linked ? 'success.main' : broken ? 'warning.main' : 'text.secondary' }}>
                {linked ? t('fleet.cloud.accountReady') : broken ? t('fleet.cloud.accountBroken') : t('fleet.cloud.noAccount')}
              </Typography>
            </ButtonBase>
          );
        })}
      </Box>

      {provider && usable.length === 0 && (
        <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 3, p: 2 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 760, mb: 0.5 }}>{t('fleet.cloud.linkAccount', { provider: PROVIDER_NAMES[provider] })}</Typography>
          {providerAccounts.length > 0 && <Alert severity="warning" variant="outlined" sx={{ mb: 1.5 }}>{t('fleet.cloud.accountInvalid')}</Alert>}
          <AccountForm key={provider} provider={provider} actions={actions} onSaved={(saved) => { setAccountId(saved.accountId); onAccountsChanged(); }} />
        </Box>
      )}

      {provider && account && (
        <Stack spacing={2}>
          {usable.length > 1 && (
            <FormControl size="small" sx={{ maxWidth: 360 }}>
              <InputLabel id="fleet-cloud-account">{t('fleet.cloud.account')}</InputLabel>
              <Select labelId="fleet-cloud-account" label={t('fleet.cloud.account')} value={account.accountId} onChange={(event) => setAccountId(String(event.target.value))} disabled={working}>
                {usable.map((entry) => <MenuItem key={entry.accountId} value={entry.accountId}>{entry.label}{entry.identity ? ` · ${entry.identity}` : ''}</MenuItem>)}
              </Select>
            </FormControl>
          )}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <TextField
              label={t('fleet.cloud.name')}
              value={name}
              placeholder={defaultName}
              onChange={(event) => setName(event.target.value)}
              size="small"
              disabled={working}
              slotProps={{ htmlInput: { maxLength: 64 } }}
              sx={{ flex: 1 }}
            />
            {provider !== 'docker' && (
              <TextField
                label={t('fleet.cloud.region')}
                value={region}
                placeholder={t('fleet.cloud.regionDefault')}
                onChange={(event) => setRegion(event.target.value)}
                size="small"
                disabled={working}
                slotProps={{ htmlInput: { maxLength: 40, spellCheck: false } }}
                sx={{ width: { sm: 220 } }}
              />
            )}
          </Stack>
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 760, mb: 1 }}>{t('fleet.cloud.size')}</Typography>
            {machines.loading && !machines.info ? <CircularProgress size={18} aria-label={t('fleet.common.loading')} /> : (
              <SizeOptions sizes={sizes} value={chosenSize} onChange={setSize} name={t('fleet.cloud.size')} />
            )}
            {!machines.loading && offered.length === 0 && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75 }}>{t('fleet.cloud.noPrices')}</Typography>
            )}
          </Box>
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 760, mb: 0.5 }}>{t('fleet.power.title')}</Typography>
            <PowerOptions power={power.power} idleMinutes={power.idleMinutes} onChange={(nextPower, idleMinutes) => setPower({ power: nextPower, idleMinutes })} />
          </Box>
          <Accordion
            expanded={copyOpen}
            onChange={(_, expanded) => setCopyOpen(expanded)}
            disableGutters
            elevation={0}
            sx={{ border: 1, borderColor: 'divider', borderRadius: '12px !important', '&:before': { display: 'none' }, bgcolor: 'transparent' }}
          >
            <AccordionSummary expandIcon={<ExpandMoreRounded />}>
              <Box>
                <Typography variant="subtitle2" sx={{ fontWeight: 760 }}>{t('fleet.cloud.copyTitle')}</Typography>
                <Typography variant="caption" color="text.secondary">
                  {copyItems.length ? t('fleet.cloud.copyChosen', { count: copyItems.length }) : t('fleet.cloud.copyNone')}
                </Typography>
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              <CopyPicker items={local.items} loading={local.loading} value={copyItems} onChange={setCopyItems} withSecrets={withSecrets} onWithSecretsChange={setWithSecrets} />
            </AccordionDetails>
          </Accordion>

          {problem && <FleetProblemAlert problem={problem} onRetry={() => { void start(); }} retrying={sending} />}

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
            <Typography variant="body2" color="text.secondary">
              {typeof hourly === 'number' ? t('fleet.cloud.costSummary', { amount: money(hourly) }) : t('fleet.cloud.costUnknown')}
            </Typography>
            <Button
              variant="contained"
              size="large"
              disabled={working || !chosenSize}
              onClick={() => { void start(); }}
              startIcon={working ? <CircularProgress size={18} color="inherit" /> : <RocketLaunchRounded />}
              sx={{ fontWeight: 780, borderRadius: 2.5, px: 3 }}
            >
              {working ? t('fleet.cloud.startingButton') : t('fleet.cloud.start', { provider: PROVIDER_NAMES[provider] })}
            </Button>
          </Stack>
        </Stack>
      )}
    </Stack>
  );
}
