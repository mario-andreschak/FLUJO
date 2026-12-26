"use client";

import { useEffect, useState } from 'react';
import { v4 as uuid } from 'uuid';
import { useFrame } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { followPersonHere, isPersonHere, lastTouchAt } from '@/frontend/hooks/personHere';
import { createLater } from '@/frontend/hooks/timing';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { PhonesView } from '@/shared/types/phones';
import { createLogger } from '@/utils/logger';
import { PHONES, phoneWorker, renew, savedPhone, useThisPhone } from './messages';
import { offlinePage, type OfflineLook } from './offlinePage';
import { isOnHomeScreen, isPhone } from './thisPhone';

const log = createLogger('frontend/phone/PhoneUpkeep');
const TOPICS: readonly ChangeTopic[] = ['phones'];
const SAY_AGAIN_MS = 60_000;

const noteFailure = (cause: unknown) => log.debug('Something for this phone has to wait for the next opening', cause);

/** Phones wait with their messages while somebody uses this window. */
function sayUse(): () => void {
  const window = uuid();
  const again = createLater();
  let wasHere = false;
  const say = (left: boolean, cleared?: string) => {
    const body = JSON.stringify({ window, agoMs: Math.max(0, Date.now() - lastTouchAt()), left, cleared });
    fetch(`${PHONES}/here`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body }).catch(noteFailure);
  };
  const look = () => {
    const isHere = isPersonHere();
    if (isHere || wasHere) say(!isHere, isHere && !wasHere ? savedPhone().id : undefined);
    wasHere = isHere;
    if (isHere) again(look, SAY_AGAIN_MS);
    else again.cancel();
  };
  const stop = followPersonHere(look);
  look();
  return () => {
    stop();
    again.cancel();
    if (wasHere) say(true);
  };
}

async function keepOfflinePage(page: string): Promise<void> {
  const kept = await caches.open('flujo');
  await kept.put('/phone-offline', new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
}

/** Whoever opened FLUJO sees there what the messages were about. */
async function clearMessages(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration();
  for (const message of await registration?.getNotifications() ?? []) message.close();
}

/** What FLUJO does for the phones of a person each time it is open: on the phone itself, and in every other window. */
export default function PhoneUpkeep() {
  const { locale, t } = useI18n();
  const shownAsWaiting = useFrame()?.waiting ?? 0;
  const [phones, setPhones] = useState<PhonesView>();
  useUpToDate(TOPICS, async () => setPhones(await request<PhonesView>(PHONES)));
  const hasPhones = Boolean(phones?.phones.length);
  const { id } = useThisPhone();
  const isListed = phones?.phones.some((phone) => phone.id === id);
  const waiting = phones?.waiting ?? shownAsWaiting;
  const offline = offlinePage({ language: locale, title: t('phone.offline.title'), text: t('phone.offline.text') }, lookOf());

  useEffect(() => hasPhones ? sayUse() : undefined, [hasPhones]);
  useEffect(() => {
    if (isOnItsOwn()) navigator.setAppBadge?.(waiting).catch(noteFailure);
  }, [waiting]);
  useEffect(() => {
    if (hasWorker()) phoneWorker().then(() => keepOfflinePage(offline)).catch(noteFailure);
  }, [offline]);
  useEffect(() => {
    if (hasWorker()) renew(locale).catch(noteFailure);
  }, [locale, isListed]);
  useEffect(() => {
    if (!hasWorker()) return undefined;
    const look = () => { if (isPersonHere()) clearMessages().catch(noteFailure); };
    const stop = followPersonHere(look);
    look();
    return stop;
  }, []);
  return null;
}

const isOnItsOwn = (): boolean => isPhone() || isOnHomeScreen();
const hasWorker = (): boolean => isOnItsOwn() && 'serviceWorker' in navigator && 'caches' in window;

function lookOf(): OfflineLook {
  const chosen = typeof window === 'undefined' ? null : window.localStorage.getItem('flujo-theme');
  return chosen === 'light' || chosen === 'dark' ? chosen : 'system';
}
