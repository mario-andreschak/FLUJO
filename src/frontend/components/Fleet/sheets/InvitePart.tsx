'use client';

import { useEffect, useState } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { Field, Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { serverNow } from '@/frontend/services/serverClock';
import { parseFleetInviteLink, type FleetInvite, type FleetProblem, type FleetReachView } from '@/shared/types/fleet';
import { FLEET_API } from '../api';
import FingerprintWords from '../FingerprintWords';
import FleetProblemAlert from '../FleetProblemAlert';
import type { FleetActionRunner } from '../useFleetAction';
import SheetButtons from './SheetButtons';

const REACH_TIMEOUT_MS = 90_000;

function countdownText(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** The address other machines call this one at: without it an invitation cannot work. */
function inviteAddress(invite: Pick<FleetInvite, 'inviteLink'>): string | null {
  return parseFleetInviteLink(invite.inviteLink)?.address ?? null;
}

/** The home network is switched on, yet this computer has no address other computers at home can use. */
function networkOnWithoutAddress(reach: Pick<FleetReachView, 'settings' | 'addresses' | 'listener'>): boolean {
  return reach.settings.network && !reach.listener.problem && !reach.addresses.some((entry) => entry.source === 'network');
}

/** Only the home network has a plain `http://` address in an invitation, and calls there go through this computer's firewall. */
const isHomeNetwork = (address: string) => address.toLowerCase().startsWith('http://');

/** An invitation without an address: offers to let computers on this network reach this one, or names the other ways. */
function NoAddress({ isInsideContainer, hasNoNetworkAddress, isOpening, onOpenNetwork, onOpenReach }: {
  hasNoNetworkAddress: boolean;
  isInsideContainer: boolean;
  isOpening: boolean;
  onOpenNetwork: () => void;
  onOpenReach: () => void;
}) {
  const { t } = useI18n();
  return (
    <Alert severity="warning">
      <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Typography sx={{ fontWeight: 570 }}>{t('fleet.invite.noAddressTitle')}</Typography>
        <Typography variant="body2">{t(isInsideContainer ? 'fleet.invite.container' : hasNoNetworkAddress ? 'fleet.invite.noNetworkAddress' : 'fleet.invite.noAddressBody')}</Typography>
        {isInsideContainer && <MainButton size="small" onClick={onOpenReach}>{t('fleet.invite.setAddress')}</MainButton>}
        {!hasNoNetworkAddress && <MainButton size="small" disabled={isOpening} onClick={onOpenNetwork}>{t('fleet.reach.network.label')}</MainButton>}
        <Typography variant="body2">{t('fleet.invite.otherWaysHelp')}</Typography>
        <QuietButton size="small" sx={{ ml: -1 }} onClick={onOpenReach}>{t('fleet.invite.otherWays')}</QuietButton>
      </Stack>
    </Alert>
  );
}

/** A one-time invitation for another computer, with the four words both sides compare. */
export default function InvitePart({ actions, onOpenReach }: { actions: FleetActionRunner; onOpenReach: () => void }) {
  const { t } = useI18n();
  const { run } = actions;
  const [invite, setInvite] = useState<FleetInvite | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [reachProblem, setReachProblem] = useState<FleetProblem | null>(null);
  const [hasNoNetworkAddress, setHasNoNetworkAddress] = useState(false);
  const [isInsideContainer, setIsInsideContainer] = useState(false);
  const [left, setLeft] = useState(0);
  const [round, setRound] = useState(0);
  const [copied, setCopied] = useState<boolean>();

  useEffect(() => {
    let isCurrent = true;
    void run<FleetInvite>('invite', FLEET_API.invites, { method: 'POST' }).then((result) => {
      if (!isCurrent) return;
      setProblem(result.ok ? null : result.problem);
      setCopied(undefined);
      if (!result.ok) return;
      setInvite(result.data);
      setLeft(Date.parse(result.data.expiresAt) - serverNow());
    });
    return () => { isCurrent = false; };
  }, [run, round]);
  useInterval(() => { if (invite) setLeft(Date.parse(invite.expiresAt) - serverNow()); }, invite ? 1000 : null);

  const again = () => setRound((value) => value + 1);
  const openNetwork = async () => {
    setReachProblem(null);
    const result = await run<FleetReachView>('reach-network', FLEET_API.reach, { method: 'PATCH', body: { network: true }, timeoutMs: REACH_TIMEOUT_MS });
    if (!result.ok) {
      setReachProblem(result.problem);
      return;
    }
    setReachProblem(result.data.listener.problem ?? null);
    setHasNoNetworkAddress(networkOnWithoutAddress(result.data));
    setIsInsideContainer(result.data.isInsideContainer === true);
    again();
  };

  if (problem) return <FleetProblemAlert problem={problem} onRetry={again} retrying={actions.isPending('invite')} />;
  if (!invite) return <Spinner />;
  const address = inviteAddress(invite);
  const isExpired = left <= 0;
  return (
    <Stack spacing={2}>
      <Typography color="textSecondary">{t('fleet.invite.intro')}</Typography>
      {!address && (
        <NoAddress
          isInsideContainer={isInsideContainer}
          hasNoNetworkAddress={hasNoNetworkAddress}
          isOpening={actions.isPending('reach-network') || actions.isPending('invite')}
          onOpenNetwork={() => { void openNetwork(); }}
          onOpenReach={onOpenReach}
        />
      )}
      {reachProblem && <FleetProblemAlert dense problem={reachProblem} onRetry={() => { void openNetwork(); }} retrying={actions.isPending('reach-network')} />}
      <Field
        label={t('fleet.invite.linkLabel')}
        help={isExpired ? undefined : t('fleet.invite.expiresIn', { time: countdownText(left) })}
        error={isExpired && t('fleet.invite.expired')}
        value={invite.inviteLink}
        onFocus={(event) => event.target.select()}
        slotProps={{ htmlInput: { readOnly: true, spellCheck: false } }}
      />
      <SheetButtons>
        <QuietButton disabled={actions.isPending('invite')} onClick={again}>{t('fleet.invite.newLink')}</QuietButton>
        <MainButton disabled={isExpired} onClick={() => { void copyText(invite.inviteLink).then(setCopied); }}>{t(copied ? 'fleet.invite.copied' : 'fleet.invite.copy')}</MainButton>
      </SheetButtons>
      {copied === false && <Typography role="alert" variant="body2" color="error">{t('fleet.invite.copyFailed')}</Typography>}
      <Box component="ol" sx={{ m: 0, pl: 2.5, '& li': { mb: 0.5 } }}>
        {(['fleet.invite.step1', 'fleet.invite.step2', 'fleet.invite.step3'] as const).map((step) => <Typography component="li" key={step}>{t(step)}</Typography>)}
      </Box>
      <FingerprintWords fingerprint={invite.fingerprint} />
      {address && !isExpired && <Typography role="status" color="textSecondary">{t('fleet.invite.waiting')}</Typography>}
      {address && (
        <Fold title={t('machines.invite.noConnection')}>
          <Typography variant="body2" color="textSecondary">{t('fleet.invite.address', { address })}</Typography>
          {isHomeNetwork(address) && <Typography variant="body2" color="textSecondary" sx={{ mt: 1 }}>{t('fleet.invite.firewallHint')}</Typography>}
        </Fold>
      )}
    </Stack>
  );
}
