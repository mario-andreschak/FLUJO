'use client';

import React, { useEffect, useState } from 'react';
import { Alert, AlertTitle, Box, Button, CircularProgress, IconButton, InputAdornment, Stack, TextField, Tooltip, Typography } from '@mui/material';
import WifiRounded from '@mui/icons-material/WifiRounded';
import type { FleetInvite, FleetProblem, FleetReachView } from '@/shared/types/fleet';
import { parseFleetInviteLink } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { FLEET_API } from './api';
import FingerprintWords from './FingerprintWords';
import FleetProblemAlert from './FleetProblemAlert';
import type { FleetActionRunner } from './useFleetAction';

export interface InvitePaneProps {
  actions: FleetActionRunner;
  onNotice: (text: string) => void;
  /** Shows this FLUJO's own panel, where Tailscale and a tunnel are set up. */
  onOpenReach: () => void;
}

const REACH_TIMEOUT_MS = 90_000;

export function countdownText(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Whether another FLUJO can call this one with the invite: it needs the address the link carries. */
export function inviteAddress(invite: Pick<FleetInvite, 'inviteLink'>): string | null {
  return parseFleetInviteLink(invite.inviteLink)?.address ?? null;
}

/** The home network is switched on, yet this computer has no address other computers at home can use. */
export function networkOnWithoutAddress(reach: Pick<FleetReachView, 'settings' | 'addresses' | 'listener'>): boolean {
  return reach.settings.network && !reach.listener.problem && !reach.addresses.some((entry) => entry.source === 'network');
}

/** Only the home network has a plain `http://` address in an invite, and calls there go through this computer's firewall. */
function homeNetworkAddress(address: string | null): boolean {
  return Boolean(address?.toLowerCase().startsWith('http://'));
}

/**
 * Makes a one-time link for another FLUJO to join this one, with the four words to compare and a live countdown.
 * A link without an address cannot work: the pane says so and offers to let FLUJOs on this network reach this one;
 * when that is on and still gives no address, it points to Tailscale or a tunnel instead.
 */
export default function InvitePane({ actions, onNotice, onOpenReach }: InvitePaneProps) {
  const { t } = useI18n();
  const [invite, setInvite] = useState<FleetInvite | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [reachProblem, setReachProblem] = useState<FleetProblem | null>(null);
  const [noNetworkAddress, setNoNetworkAddress] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [round, setRound] = useState(0);
  const run = actions.run;

  useEffect(() => {
    let current = true;
    void run<FleetInvite>('invite', FLEET_API.invites, { method: 'POST', body: {} }).then((result) => {
      if (!current) return;
      if (!result.ok || !result.data?.inviteLink) {
        setProblem(result.ok ? null : result.problem);
        setInvite(null);
        return;
      }
      setProblem(null);
      setInvite(result.data);
      setLeft(Date.parse(result.data.expiresAt) - Date.now());
    });
    return () => { current = false; };
  }, [run, round]);

  useInterval(() => {
    if (invite) setLeft(Date.parse(invite.expiresAt) - Date.now());
  }, invite ? 1000 : null);

  const expired = left !== null && left <= 0;
  const busy = actions.isPending('invite');
  const opening = actions.isPending('reach-network');
  const address = invite ? inviteAddress(invite) : null;

  const copy = async () => {
    if (!invite) return;
    onNotice(await copyText(invite.inviteLink) ? t('fleet.invite.copied') : t('fleet.invite.copyFailed'));
  };

  const openNetwork = async () => {
    setReachProblem(null);
    const result = await run<FleetReachView>('reach-network', FLEET_API.reach, { method: 'PATCH', body: { network: true }, timeoutMs: REACH_TIMEOUT_MS });
    if (!result.ok) {
      setReachProblem(result.problem);
      return;
    }
    if (result.data?.listener?.problem) setReachProblem(result.data.listener.problem);
    setNoNetworkAddress(Boolean(result.data && networkOnWithoutAddress(result.data)));
    setRound((value) => value + 1);
  };

  return (
    <Stack spacing={2.25} data-testid="fleet-invite-pane">
      <Typography variant="body1" color="text.secondary">{t('fleet.invite.intro')}</Typography>
      {busy && !invite && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }} role="status">
          <CircularProgress size={18} />
          <Typography variant="body2">{t('fleet.invite.making')}</Typography>
        </Stack>
      )}
      {problem && <FleetProblemAlert problem={problem} onRetry={() => setRound((value) => value + 1)} retrying={busy} />}
      {invite && !address && (
        <Alert severity="warning" variant="outlined" data-testid="fleet-invite-no-address" sx={{ borderRadius: 2.5 }}>
          <AlertTitle sx={{ fontWeight: 760 }}>{t('fleet.invite.noAddressTitle')}</AlertTitle>
          <Typography variant="body2" sx={{ mb: 1.25 }}>{t(noNetworkAddress ? 'fleet.invite.noNetworkAddress' : 'fleet.invite.noAddressBody')}</Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
            {!noNetworkAddress && (
              <Button
                variant="contained"
                onClick={() => { void openNetwork(); }}
                disabled={opening || busy}
                startIcon={opening || busy ? <CircularProgress size={16} color="inherit" /> : <WifiRounded />}
                sx={{ fontWeight: 720, textTransform: 'none' }}
              >
                {t('fleet.reach.network.label')}
              </Button>
            )}
            <Button variant={noNetworkAddress ? 'contained' : 'text'} onClick={onOpenReach} sx={{ textTransform: 'none', fontWeight: 650 }}>{t('fleet.invite.otherWays')}</Button>
          </Stack>
          {!noNetworkAddress && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>{t('fleet.reach.network.help')}</Typography>}
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>{t('fleet.invite.otherWaysHelp')}</Typography>
        </Alert>
      )}
      {reachProblem && <FleetProblemAlert problem={reachProblem} dense onRetry={() => { void openNetwork(); }} retrying={opening} />}
      {invite && (
        <>
          <TextField
            label={t('fleet.invite.linkLabel')}
            value={invite.inviteLink}
            fullWidth
            disabled={expired}
            onFocus={(event) => event.target.select()}
            slotProps={{
              htmlInput: { readOnly: true, spellCheck: false, style: { fontFamily: 'var(--font-geist-mono, monospace)', fontSize: '0.85rem' } },
              input: {
                endAdornment: (
                  <InputAdornment position="end">
                    <Tooltip title={t('fleet.invite.copy')}>
                      <span>
                        <IconButton aria-label={t('fleet.invite.copy')} onClick={() => { void copy(); }} disabled={expired} edge="end">
                          <ActionIcon.Copy />
                        </IconButton>
                      </span>
                    </Tooltip>
                  </InputAdornment>
                ),
              },
            }}
          />
          {address && <Typography variant="caption" color="text.secondary" data-testid="fleet-invite-address">{t('fleet.invite.address', { address })}</Typography>}
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 760, mb: 1 }}>{t('fleet.invite.wordsTitle')}</Typography>
            <FingerprintWords fingerprint={invite.fingerprint} />
          </Box>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
            <Typography variant="body2" role="timer" aria-live="off" sx={{ fontWeight: 650, color: expired ? 'error.main' : 'text.secondary' }}>
              {expired ? t('fleet.invite.expired') : t('fleet.invite.expiresIn', { time: countdownText(left ?? 0) })}
            </Typography>
            <Stack direction="row" spacing={1}>
              <Button variant={expired ? 'contained' : 'outlined'} onClick={() => setRound((value) => value + 1)} disabled={busy} startIcon={<ActionIcon.Refresh />}>
                {t('fleet.invite.newLink')}
              </Button>
              <Button variant={expired || !address ? 'outlined' : 'contained'} onClick={() => { void copy(); }} disabled={expired} startIcon={<ActionIcon.Copy />}>
                {t('fleet.invite.copy')}
              </Button>
            </Stack>
          </Stack>
          <Box component="ol" sx={{ m: 0, pl: 2.5, color: 'text.secondary', '& li': { mb: 0.5 } }}>
            <li><Typography variant="body2">{t('fleet.invite.step1')}</Typography></li>
            <li><Typography variant="body2">{t('fleet.invite.step2')}</Typography></li>
            <li><Typography variant="body2">{t('fleet.invite.step3')}</Typography></li>
          </Box>
          {address && !expired && (
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }} role="status">
              <CircularProgress size={14} thickness={5} />
              <Typography variant="body2" color="text.secondary">{t('fleet.invite.waiting')}</Typography>
            </Stack>
          )}
          {homeNetworkAddress(address) && !expired && (
            <Typography variant="caption" color="text.secondary" data-testid="fleet-invite-firewall">{t('fleet.invite.firewallHint')}</Typography>
          )}
        </>
      )}
    </Stack>
  );
}
