'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  List,
  ListItemButton,
  ListItemText,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import CheckCircleRounded from '@mui/icons-material/CheckCircleRounded';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { FLEET_API, fleetRequest } from '@/frontend/components/Fleet/api';
import FleetProblemAlert from '@/frontend/components/Fleet/FleetProblemAlert';
import { kindName, machineStateName } from '@/frontend/components/Fleet/fleetText';
import KindLogo from '@/frontend/components/Fleet/KindLogo';
import { offerSections, type Offer } from '@/frontend/components/Fleet/UseHereDialog';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { a2aService } from '@/frontend/services/a2a';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { A2APeerView } from '@/shared/types/a2a';
import type { FleetDirectoryEntry, FleetProblem } from '@/shared/types/fleet';
import type { Model } from '@/shared/types/model';
import { useChatModels } from './hooks/useChatModels';
import { a2aPick, fleetPick, modelLabel, savedModelPick, savedModelsOf, type RemotePick } from './remotePick';

export interface RemoteAndA2APickerProps {
  /** `lead` picks the one that answers in this chat; `guests` picks any number for a meeting or a second opinion. */
  purpose: 'lead' | 'guests';
  pickedKeys?: ReadonlySet<string>;
  /** The pick that is being set up right now. */
  pendingKey?: string | null;
  disabled?: boolean;
  onPickFleet: (pick: RemotePick) => void;
  onPickA2A: (pick: RemotePick, peer: A2APeerView) => void;
}

type Loaded<T, P> = { attempt: number; items: T[]; problem: P | null };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The outside agents and the linked machines, each shown as soon as it is there. */
function useRemoteTargets() {
  const translate = useLatest(useI18n().t);
  const [attempt, setAttempt] = useState(0);
  const [peers, setPeers] = useState<Loaded<A2APeerView, string>>({ attempt: -1, items: [], problem: null });
  const [machines, setMachines] = useState<Loaded<FleetDirectoryEntry, FleetProblem>>({ attempt: -1, items: [], problem: null });

  useEffect(() => {
    let current = true;
    void a2aService.listPeers().then(
      (items) => { if (current) setPeers({ attempt, items, problem: null }); },
      (error) => { if (current) setPeers((before) => ({ attempt, items: before.items, problem: errorText(error) })); },
    );
    void fleetRequest<{ machines?: FleetDirectoryEntry[] }>(withWorkspaceUrl(FLEET_API.directory), { timeoutMs: 90_000 }, translate.current).then((result) => {
      if (!current) return;
      if (!result.ok) {
        setMachines((before) => ({ attempt, items: before.items, problem: result.problem }));
        return;
      }
      const items = Array.isArray(result.data?.machines) ? result.data.machines.filter((machine) => !machine.isThis) : [];
      setMachines({ attempt, items, problem: null });
    });
    return () => { current = false; };
  }, [attempt, translate]);

  return {
    attempt,
    peers,
    machines,
    peersLoading: peers.attempt !== attempt,
    machinesLoading: machines.attempt !== attempt,
    reload: () => setAttempt((value) => value + 1),
  };
}

function Loading({ text }: { text: string }) {
  return (
    <Stack direction="row" spacing={1.25} role="status" sx={{ alignItems: 'center', py: 1 }}>
      <CircularProgress size={18} />
      <Typography variant="body2" color="text.secondary">{text}</Typography>
    </Stack>
  );
}

interface PickRowProps extends Pick<RemoteAndA2APickerProps, 'purpose' | 'pickedKeys' | 'pendingKey'> {
  pick: RemotePick;
  title: string;
  note?: string;
  badge?: string;
  disabled?: boolean;
  onPick: () => void;
}

function PickRow({ pick, title, note, badge, disabled, purpose, pickedKeys, pendingKey, onPick }: PickRowProps) {
  const picked = pickedKeys?.has(pick.key) ?? false;
  return (
    <ListItemButton
      dense
      disabled={disabled || Boolean(pendingKey)}
      selected={picked}
      aria-pressed={purpose === 'guests' ? picked : undefined}
      onClick={onPick}
      sx={{ borderRadius: 1.5, gap: 1, minHeight: 44 }}
    >
      <ListItemText
        primary={title}
        secondary={note}
        slotProps={{ primary: { sx: { fontWeight: 600, overflowWrap: 'anywhere' } }, secondary: { sx: { overflowWrap: 'anywhere' } } }}
        sx={{ minWidth: 0 }}
      />
      {badge && <Chip size="small" variant="outlined" label={badge} />}
      {pendingKey === pick.key && <CircularProgress size={16} />}
      {picked && <CheckCircleRounded fontSize="small" color="primary" aria-hidden />}
    </ListItemButton>
  );
}

type SharedPickProps = Pick<RemoteAndA2APickerProps, 'purpose' | 'pickedKeys' | 'pendingKey' | 'disabled'>;

/** One linked machine: its state, what is wrong and what to do, and what it shares under the Fleet page's names. */
function MachineCard({ machine, models, onPick, onRetry, disabled, ...picking }: SharedPickProps & {
  machine: FleetDirectoryEntry;
  models: readonly Model[];
  onPick: (pick: RemotePick) => void;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  const allowed = machine.scopesHeld.includes('models');
  const saved = savedModelsOf(models, machine.machineId);
  const callAsOf = (offer: Offer) => (offer.kind === 'agent' ? machine.offers?.agents : machine.offers?.models)?.find((entry) => entry.id === offer.id)?.callAs;
  const sections = offerSections(machine.offers).filter((section) => section.kind !== 'tools' && section.offers.length > 0);

  const explanation = (() => {
    if (machine.problem) return <FleetProblemAlert problem={machine.problem} dense onRetry={onRetry} />;
    const text = !allowed ? t('fleet.use.needModels', { name: machine.name })
      : machine.offers ? (machine.offers.models.length === 0 ? t('fleet.use.noModels', { name: machine.name }) : null)
        : machine.state === 'sleeping' ? t(saved.length > 0 ? 'chat.remote.asleepSaved' : 'fleet.use.asleep', { name: machine.name })
          : t('chat.remote.cannotAsk', { name: machine.name, state: machineStateName(machine, t) });
    return text && (
      <Alert
        severity="info"
        variant="outlined"
        sx={{ borderRadius: 2.5, py: 0.25 }}
        action={machine.offers ? undefined : <Button component={Link} href="/fleet" size="small" color="inherit">{t('fleet.fromWaves.open')}</Button>}
      >
        {text}
      </Alert>
    );
  })();

  return (
    <Paper variant="outlined" role="group" aria-label={machine.name} sx={{ p: 1.25, borderRadius: 2 }}>
      <Stack spacing={1}>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <KindLogo kind={machine.kind} size={26} dimmed={machine.state !== 'online'} />
          <Typography variant="subtitle2" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{machine.name}</Typography>
          <Typography variant="caption" color="text.secondary">{kindName(machine.kind, t)}</Typography>
          <Chip size="small" color={machine.state === 'online' ? 'success' : machine.state === 'failed' ? 'error' : 'default'} label={machineStateName(machine, t)} />
        </Stack>
        {explanation}
        {sections.map((section) => (
          <Box key={section.kind} role="group" aria-label={t(section.title)}>
            <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700 }}>{t(section.title)}</Typography>
            <List dense disablePadding>
              {section.offers.map((offer) => {
                const callAs = callAsOf(offer);
                if (!callAs) return null;
                const pick = fleetPick(machine, { name: offer.name, callAs, kind: offer.kind === 'agent' ? 'agent' : 'model' }, models);
                return (
                  <PickRow
                    key={offer.id}
                    {...picking}
                    pick={pick}
                    title={offer.name}
                    note={pick.input.modelId ? t('chat.remote.savedHere', { name: pick.name }) : undefined}
                    badge={offer.isDefault ? t('fleet.use.default') : undefined}
                    disabled={disabled || !allowed}
                    onPick={() => onPick(pick)}
                  />
                );
              })}
            </List>
          </Box>
        ))}
        {!machine.offers && saved.length > 0 && (
          <List dense disablePadding>
            {saved.map((model) => {
              const pick = savedModelPick(model);
              return (
                <PickRow
                  key={model.id}
                  {...picking}
                  pick={pick}
                  title={model.fleet?.offered ?? modelLabel(model)}
                  note={t('chat.remote.savedHere', { name: pick.name })}
                  disabled={disabled || !allowed}
                  onPick={() => onPick(pick)}
                />
              );
            })}
          </List>
        )}
      </Stack>
    </Paper>
  );
}

/** One outside agent. A guest can also be asked for a single skill of it. */
function OutsideAgent({ peer, onPick, disabled, ...picking }: SharedPickProps & {
  peer: A2APeerView;
  onPick: (pick: RemotePick) => void;
}) {
  const skills = picking.purpose === 'guests' && peer.card.skills.length > 1 ? peer.card.skills : [];
  const whole = a2aPick(peer);
  return (
    <Box role="group" aria-label={peer.name}>
      <List dense disablePadding>
        <PickRow {...picking} pick={whole} title={peer.name} note={peer.card.description || peer.endpointUrl} disabled={disabled} onPick={() => onPick(whole)} />
        {skills.map((skill) => {
          const pick = a2aPick(peer, skill.id);
          return <Box key={skill.id} sx={{ pl: 2 }}><PickRow {...picking} pick={pick} title={skill.name} note={skill.description} disabled={disabled} onPick={() => onPick(pick)} /></Box>;
        })}
      </List>
    </Box>
  );
}

/** AI models and agents of the linked machines, and outside agents, to pick from in a chat, a second opinion or a meeting. */
export default function RemoteAndA2APicker({ purpose, pickedKeys, pendingKey = null, disabled = false, onPickFleet, onPickA2A }: RemoteAndA2APickerProps) {
  const { t } = useI18n();
  const { attempt, peers, machines, peersLoading, machinesLoading, reload } = useRemoteTargets();
  const models = useChatModels(`remote:${attempt}`);
  const picking = { purpose, pickedKeys, pendingKey, disabled };

  return (
    <Stack spacing={2.5}>
      <Box component="section" aria-label={t('chat.a2a.fleetSection')}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 0.5 }}>
          <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700, flex: 1 }}>{t('chat.a2a.fleetSection')}</Typography>
          <Button size="small" onClick={reload} disabled={machinesLoading || peersLoading} startIcon={<ActionIcon.Refresh fontSize="small" />}>{t('chat.remote.refresh')}</Button>
        </Stack>
        <Stack spacing={1.25}>
          {machines.items.length > 0 && <Typography variant="body2" color="text.secondary">{t('chat.remote.addsModel')}</Typography>}
          {machines.problem && <FleetProblemAlert problem={machines.problem} dense onRetry={reload} retrying={machinesLoading} />}
          {machines.items.map((machine) => (
            <MachineCard key={machine.machineId} {...picking} machine={machine} models={models.all} onPick={onPickFleet} onRetry={reload} />
          ))}
          {machinesLoading ? <Loading text={t('chat.remote.loadingMachines')} /> : machines.items.length === 0 && !machines.problem && (
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Typography variant="body2" color="text.secondary">{t('chat.remote.noMachines')}</Typography>
              <Button component={Link} href="/fleet" size="small">{t('fleet.fromWaves.open')}</Button>
            </Stack>
          )}
        </Stack>
      </Box>

      <Box component="section" aria-label={t('fleet.outside.title')}>
        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700, mb: 0.5 }}>{t('fleet.outside.title')}</Typography>
        <Stack spacing={1}>
          {peers.problem && (
            <Alert severity="error" action={<Button size="small" color="inherit" onClick={reload}>{t('chat.target.retry')}</Button>}>
              {t('chat.a2a.loadFailed', { error: peers.problem })}
            </Alert>
          )}
          {peers.items.map((peer) => <OutsideAgent key={peer.id} {...picking} peer={peer} onPick={(pick) => onPickA2A(pick, peer)} />)}
          {peersLoading ? <Loading text={t('chat.a2a.loading')} /> : !peers.problem && (
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              {peers.items.length === 0 && <Typography variant="body2" color="text.secondary">{t('fleet.outside.empty')}</Typography>}
              <Button component={Link} href="/fleet" size="small">{t('fleet.outside.connect')}</Button>
            </Stack>
          )}
        </Stack>
      </Box>
    </Stack>
  );
}
