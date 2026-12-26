"use client";

import React, { useId, useState } from 'react';
import { Alert, Box, FormControl, InputLabel, Link, MenuItem, Select, Stack, Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { MORE } from '@/frontend/components/Help/guides';
import { useNewsWords, whatHappensToWork } from '@/frontend/components/NewVersion/NewVersionLine';
import { useVersionNews, type KnownNews } from '@/frontend/components/NewVersion/useVersionNews';
import { TurnOnForm } from '@/frontend/components/Settings/accounts/SignIn';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { MainButton, PageHead, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useReading } from '@/frontend/hooks/useReading';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { request } from '@/frontend/utils/request';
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

/** What was chosen counts after a new start. FLUJO does that by itself where whatever started it can start it again. */
function StartAgain({ installMode }: Pick<NetworkExposure, 'installMode'>) {
  const { t, tp } = useI18n();
  const { reading, ...doings } = useVersionNews();
  return (
    <WhenRead from={reading}>
      {(news) => (
        <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
          <Starting news={news} {...doings} />
          {!news.renewal && (
            <>
              <Typography>{[t('phone.open.restart'), news.canStartAgain ? whatHappensToWork(news, { t, tp }) : t('phone.open.restartByHand')].filter(Boolean).join(' ')}</Typography>
              {news.canStartAgain && (
                <MainButton disabled={doings.doing !== undefined} onClick={() => void doings.act('startAgain')}>{t('phone.open.restartNow')}</MainButton>
              )}
            </>
          )}
          {installMode === 'container' && <Alert severity="warning">{t('settings.network.containerPorts')}</Alert>}
        </Stack>
      )}
    </WhenRead>
  );
}

function Starting({ news, isAway, notDone }: KnownNews) {
  const { t } = useI18n();
  const words = useNewsWords({ news, isAway });
  if (notDone) return <Typography role="alert" color="error">{t('newVersion.notAnswering')}</Typography>;
  return news.renewal ? <Typography role="status">{words}</Typography> : null;
}

/** Lets the devices at home in. The rules are those of Settings: first a sign-in, then a new start. */
function OpenForHome() {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  const exposure = useReading<NetworkExposure>(EXPOSURE, request, VERSIONS);
  const [asksForSignIn, setAsksForSignIn] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const open = async () => exposure.show(await request<NetworkExposure>(EXPOSURE, 'PATCH', { chosen: 'network' }));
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
    <WhenRead from={exposure}>
      {({ chosen, active, isSignInSetUp, installMode }) => {
        if (chosen !== 'localhost' && active === 'localhost' && isSignInSetUp) return <StartAgain installMode={installMode} />;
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
  const wayIn = useReading<WayIn>(page && !kind ? `${PHONES}/way-in?page=${encodeURIComponent(page)}` : null, request, VERSIONS);
  const [address, setAddress] = useState<string>();
  const addresses = wayIn.value?.addresses ?? [];
  const chosen = addresses.find((one) => one.address === address) ?? addresses[0];
  const isSecure = kind ? page.startsWith('https:') : chosen?.isSecure;
  return (
    <Stack spacing={4}>
      <PageHead title={t('phone.title')} />
      {!kind && (
        <WhenRead from={wayIn}>
          {({ isOpen }) => {
            if (!isOpen) return <Closed />;
            return chosen ? <Scan addresses={addresses} chosen={chosen} choose={setAddress} /> : <Typography sx={{ maxWidth: 720 }}>{t('phone.address.none')}</Typography>;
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
  );
}
