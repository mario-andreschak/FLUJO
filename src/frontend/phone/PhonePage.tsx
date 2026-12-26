"use client";

import React, { useId, useState } from 'react';
import { Alert, Box, FormControl, InputLabel, Link, MenuItem, Select, Stack, Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { MORE } from '@/frontend/components/Help/guides';
import { TurnOnForm } from '@/frontend/components/Settings/accounts/SignIn';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { MainButton, PageHead, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useReading } from '@/frontend/hooks/useReading';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { request } from '@/frontend/utils/request';
import type { WayIn } from '@/shared/types/phones';
import type { NetworkExposure } from '@/shared/types/storage';
import { PHONES } from './messages';
import QrCode from './QrCode';
import { phoneKind } from './thisPhone';

const EXPOSURE = '/api/network-exposure';

/** Lets the devices at home in. The rules are those of Settings: first a sign-in, then a new start. */
function OpenForHome() {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  const exposure = useReading<NetworkExposure>(EXPOSURE);
  const [asksForSignIn, setAsksForSignIn] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const open = async () => exposure.show(await request<NetworkExposure>(EXPOSURE, 'PATCH', { chosen: 'network' }));

  return (
    <WhenRead from={exposure}>
      {({ chosen, active, isSignInSetUp, installMode }) => {
        const isOnItsWay = chosen !== 'localhost' && active === 'localhost' && isSignInSetUp;
        if (isOnItsWay) {
          return (
            <Stack spacing={1}>
              <Alert severity="info">{t('phone.open.restart')}</Alert>
              {installMode === 'container' && <Alert severity="warning">{t('settings.network.containerPorts')}</Alert>}
            </Stack>
          );
        }
        if (asksForSignIn) {
          return (
            <>
              <Alert severity="info" sx={{ mb: 2 }}>{t('people.reach.signInFirst')}</Alert>
              <TurnOnForm reloadPage={() => void open().catch(() => undefined).then(() => window.location.reload())} />
            </>
          );
        }
        return (
          <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
            <Typography>{t('phone.open.means')}</Typography>
            <MainButton onClick={() => { if (isSignInSetUp) open().catch(setFailure); else setAsksForSignIn(true); }}>{t('phone.open')}</MainButton>
            {failure !== undefined && <Typography role="alert" color="error">{wordsOf(failure)}</Typography>}
          </Stack>
        );
      }}
    </WhenRead>
  );
}

function Closed() {
  const { t } = useI18n();
  const mayOpen = useMay('installation');
  return (
    <Box sx={{ maxWidth: 720 }}>
      <Typography sx={{ fontWeight: 570, mb: 1 }}>{t('phone.closed')}</Typography>
      {mayOpen ? <OpenForHome /> : <Typography>{t('phone.open.askAdmin')}</Typography>}
    </Box>
  );
}

function Scan({ addresses }: { addresses: WayIn['addresses'] }) {
  const { t } = useI18n();
  const labelId = useId();
  const [chosen, setChosen] = useState(0);
  const { address, isSecure } = addresses[chosen] ?? addresses[0];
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
            <Select labelId={labelId} label={t('phone.address')} value={chosen} onChange={({ target }) => setChosen(Number(target.value))}>
              {addresses.map((one, at) => <MenuItem key={one.address} value={at}>{one.address}</MenuItem>)}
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
  { kind: 'apple', name: 'phone.steps.iphone', steps: ['phone.steps.iphone.1', 'phone.steps.iphone.2', 'phone.steps.open'] },
  { kind: 'android', name: 'phone.steps.android', steps: ['phone.steps.android.1', 'phone.steps.android.2', 'phone.steps.open'] },
] as const;

/** How FLUJO comes onto the phone: the address to scan, and how to put it on the home screen. */
export default function PhonePage() {
  const { t } = useI18n();
  const kind = useBrowserValue(phoneKind, undefined);
  const page = useBrowserValue(() => window.location.origin, '');
  const wayIn = useReading<WayIn>(page && !kind ? `${PHONES}/way-in?page=${encodeURIComponent(page)}` : null);
  const hasSecure = wayIn.value?.addresses.some(({ isSecure }) => isSecure);
  return (
    <Stack spacing={4}>
      <PageHead title={t('phone.title')} />
      {!kind && (
        <WhenRead from={wayIn}>
          {({ isOpen, addresses }) => {
            if (!isOpen) return <Closed />;
            return addresses.length ? <Scan addresses={addresses} /> : <Typography sx={{ maxWidth: 720 }}>{t('phone.address.none')}</Typography>;
          }}
        </WhenRead>
      )}
      <Section title={t('phone.steps')}>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(280px, 100%), 1fr))', columnGap: 4, rowGap: 2, maxWidth: 960 }}>
          {STEPS.filter((one) => !kind || one.kind === kind).map(({ name, steps }) => (
            <Box key={name}>
              <Typography component="h3" variant="h3">{t(name)}</Typography>
              <Box component="ol" sx={{ m: 0, mt: 1, pl: 3, '& li + li': { mt: 0.5 } }}>
                {steps.map((step) => <li key={step}>{t(step)}</li>)}
              </Box>
            </Box>
          ))}
        </Box>
      </Section>
      {wayIn.value && !hasSecure && (
        <Section title={t('phone.secure')}>
          <Typography sx={{ maxWidth: 720 }}>{t('phone.secure.help')}</Typography>
          <QuietButton href={`${MORE}features/phone.md`} target="_blank" rel="noreferrer" sx={{ ml: -1.5, mt: 0.5 }}>{t('phone.secure.guide')}</QuietButton>
        </Section>
      )}
    </Stack>
  );
}
