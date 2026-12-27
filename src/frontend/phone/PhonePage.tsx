"use client";

import React, { useId, useState } from 'react';
import { Alert, Box, FormControl, InputLabel, Link, MenuItem, Select, Stack, Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { MORE } from '@/frontend/components/Help/guides';
import { StartAgain } from '@/frontend/components/NewVersion/StartAgain';
import { useWorkWords } from '@/frontend/components/NewVersion/useWorkWords';
import { TurnOnForm } from '@/frontend/components/Settings/accounts/SignIn';
import CloseForOthers from '@/frontend/components/Settings/CloseForOthers';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { MainButton, PageLayout, QuietButton, Reason, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import { reasonOf, request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { WayIn } from '@/shared/types/phones';
import type { NetworkExposure } from '@/shared/types/storage';
import { PHONES } from './messages';
import QrCode from './QrCode';
import { phoneKind } from './thisPhone';

const EXPOSURE = '/api/network-exposure';
/** The button that led here is gone, and the keyboard goes on from this place. */
const focusOnce = (place: HTMLElement | null) => place?.focus();
const VERSIONS: readonly ChangeTopic[] = ['versions'];
const USUAL_WAY_IN: WayIn = { isOpen: true, addresses: [{ address: 'https://flujo.local', isSecure: true }] };
const USUAL_EXPOSURE: NetworkExposure = {
  active: 'network', chosen: 'network', acceptsAllPages: false, isHeldBack: false, isSignInSetUp: true,
  isOnlyPerson: true, installMode: 'desktop', appViewPort: 4200, appViewAddressSet: false,
};

/** Lets the devices at home in. The rules are those of Settings: first a sign-in, then a new start. */
function OpenForHome({ exposure }: { exposure: Reading<NetworkExposure> }) {
  const { t } = useI18n();
  const [asksForSignIn, setAsksForSignIn] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const work = useWorkWords(true);
  const open = async () => exposure.show(await request<NetworkExposure>(EXPOSURE, 'PATCH', { chosen: 'network', startAgain: true }));
  const openOnceSignedIn = async () => {
    try {
      await open();
      window.location.reload();
    } catch (cause) {
      setFailure(cause);
      setAsksForSignIn(false);
      await exposure.readAgain();
    }
  };

  return (
    <WhenRead from={exposure} usually={null}>
      {(now) => {
        const { chosen, active, isSignInSetUp, installMode } = now;
        if (chosen !== 'localhost' && active === 'localhost' && isSignInSetUp) {
          return (
            <Stack spacing={2}>
              <StartAgain why={t('phone.open.restart')} />
              <CloseForOthers exposure={now} readAgain={exposure.readAgain} />
              {installMode === 'container' && <Alert severity="warning">{t('settings.network.containerPorts')}</Alert>}
            </Stack>
          );
        }
        if (asksForSignIn) {
          return (
            <>
              <Alert severity="info" tabIndex={-1} ref={focusOnce} sx={{ mb: 2 }}>{t('people.reach.signInFirst')}</Alert>
              <TurnOnForm reloadPage={() => void openOnceSignedIn()} />
            </>
          );
        }
        return (
          <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
            <Typography>{[t('phone.open.means'), isSignInSetUp && t('phone.close.startsAgain'), isSignInSetUp && work].filter(Boolean).join(' ')}</Typography>
            <MainButton onClick={() => { if (isSignInSetUp) open().catch(setFailure); else setAsksForSignIn(true); }}>{t('phone.open')}</MainButton>
            {failure !== undefined && <Typography component="div" role="alert" color="error"><Reason>{reasonOf(failure)}</Reason></Typography>}
          </Stack>
        );
      }}
    </WhenRead>
  );
}

function Closed({ exposure }: { exposure: Reading<NetworkExposure> }) {
  const { t } = useI18n();
  const mayOpen = useMay('installation');
  return (
    <Box sx={{ maxWidth: 720 }}>
      <Typography sx={{ fontWeight: 570, mb: 1 }}>{t('phone.closed')}</Typography>
      {mayOpen ? <OpenForHome exposure={exposure} /> : <Typography>{t('phone.open.askAdmin')}</Typography>}
    </Box>
  );
}


type Address = WayIn['addresses'][number];

function Scan({ addresses, chosen, choose }: { addresses: Address[]; chosen: Address; choose: (address: string) => void }) {
  const { t } = useI18n();
  const labelId = useId();
  const { address, isSecure } = chosen;
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3, alignItems: 'flex-start' }}>
      <Box sx={{ flex: '0 1 240px' }}>
        <QrCode text={address} label={t('phone.scan.picture', { address })} />
      </Box>
      <Stack spacing={1.5} sx={{ flex: '1 1 260px', minWidth: 0, maxWidth: 560 }}>
        <Typography sx={{ fontWeight: 570 }}>{t('phone.scan')}</Typography>
        {addresses.length > 1 ? (
          <FormControl fullWidth>
            <InputLabel id={labelId}>{t('phone.address')}</InputLabel>
            <Select labelId={labelId} label={t('phone.address')} value={address} onChange={({ target }) => choose(target.value)}>
              {addresses.map((one) => <MenuItem key={one.address} value={one.address}>{one.address}</MenuItem>)}
            </Select>
          </FormControl>
        ) : <Link href={address} sx={{ overflowWrap: 'anywhere' }}>{address}</Link>}
        {!isSecure && <Typography>{t('phone.address.homeOnly')}</Typography>}
        <Typography>{t('phone.who')}</Typography>
      </Stack>
    </Box>
  );
}

const STEPS = [
  { kind: 'apple', name: 'phone.steps.iphone', here: 'phone.steps.iphone.1', add: 'phone.steps.iphone.2' },
  { kind: 'android', name: 'phone.steps.android', here: 'phone.steps.android.1', add: 'phone.steps.android.2' },
] as const;

/** How FLUJO comes onto the phone: the address to scan, and how to put it on the home screen. */
export default function PhonePage() {
  const { t } = useI18n();
  const kind = useBrowserValue(phoneKind, undefined);
  const page = useBrowserValue(() => window.location.origin, '');
  const mayClose = useMay('installation');
  const wayIn = useReading<WayIn>(page && !kind ? `${PHONES}/way-in?page=${encodeURIComponent(page)}` : null, request, VERSIONS);
  const exposure = useReading<NetworkExposure>(page && !kind ? EXPOSURE : null, request, VERSIONS);
  const [address, setAddress] = useState<string>();
  const addresses = wayIn.value?.addresses ?? [];
  const chosen = addresses.find((one) => one.address === address) ?? addresses[0];
  const isSecure = kind ? page.startsWith('https:') : chosen?.isSecure;
  return (
    <PageLayout title={t('phone.title')} width={960}>
      <Stack spacing={4}>
      {!kind && (
        <WhenRead from={wayIn} usually={USUAL_WAY_IN}>
          {(shownWayIn) => {
            const shownAddresses = shownWayIn.addresses;
            const shownChosen = shownAddresses.find((one) => one.address === address) ?? shownAddresses[0];
            return (
              <WhenRead from={exposure} usually={USUAL_EXPOSURE}>
                {(network) => !shownWayIn.isOpen ? <Closed exposure={exposure} /> : (
                  <Stack spacing={2}>
                    {shownChosen ? <Scan addresses={shownAddresses} chosen={shownChosen} choose={setAddress} /> : <Typography sx={{ maxWidth: 720 }}>{t('phone.address.none')}</Typography>}
                    {mayClose && <CloseForOthers exposure={network} readAgain={exposure.readAgain} />}
                  </Stack>
                )}
              </WhenRead>
            );
          }}
        </WhenRead>
      )}
      {wayIn.value && !isSecure && (
        <Section title={t('phone.secure')}>
          <Typography sx={{ maxWidth: 720 }}>{t('phone.secure.help')}</Typography>
          <QuietButton href={`${MORE}features/phone.md`} target="_blank" rel="noreferrer" sx={{ ml: -1.5, mt: 0.5 }}>{t('phone.secure.guide')}</QuietButton>
        </Section>
      )}
      <Section title={t('phone.steps')}>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(280px, 100%), 1fr))', columnGap: 4, rowGap: 2, maxWidth: 960 }}>
          {STEPS.filter((one) => !kind || one.kind === kind).map(({ name, here, add }) => (
            <Box key={name}>
              <Typography component="h3" variant="h3">{t(name)}</Typography>
              <Box component="ol" sx={{ m: 0, mt: 1, pl: 3, '& li + li': { mt: 0.5 } }}>
                {!kind && <li>{t(here)}</li>}
                <li>{t(add)}</li>
                <li>{t('phone.steps.open')} {t(isSecure ? 'phone.steps.messages' : 'phone.steps.noMessages')}</li>
              </Box>
            </Box>
          ))}
        </Box>
      </Section>
      </Stack>
    </PageLayout>
  );
}
