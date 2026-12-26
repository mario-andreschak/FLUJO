import { useSyncExternalStore } from 'react';
import {
  followNotificationPreferences, notificationPreferences, saveNotificationPreferences, tellPreferencesChanged,
} from '@/frontend/notifications/preferences';
import { readUiPreference, writeUiPreference } from '@/frontend/hooks/useUiPreference';
import { request } from '@/frontend/utils/request';
import type { PhoneChoices, PhoneRegistration, PhonesView } from '@/shared/types/phones';
import { isOnHomeScreen, nameOfPhone, phoneKind } from './thisPhone';

export const PHONES = '/api/phones';
export const PHONES_WITH_KEY = `${PHONES}?key=1`;
const KEY = 'flujo-ui:phone';
const WORKER = '/phone-worker.js';

interface SavedPhone {
  /** Under which FLUJO knows this phone. Without it, messages are off. */
  id?: string;
  withoutName: boolean;
}

/** Whether this phone can be told something, and if not, what stands in the way. */
export type PhoneState = 'insecure' | 'home-first' | 'cannot' | 'refused' | 'off' | 'on';

export const savedPhone = (): SavedPhone => ({ withoutName: false, ...readUiPreference<Partial<SavedPhone>>(KEY, {}) });

function savePhone(change: Partial<SavedPhone>): void {
  writeUiPreference(KEY, { ...savedPhone(), ...change });
  tellPreferencesChanged();
}

export function phoneState(): PhoneState {
  if (!window.isSecureContext) return 'insecure';
  if (phoneKind() === 'apple' && !isOnHomeScreen()) return 'home-first';
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return 'cannot';
  if (Notification.permission === 'denied') return 'refused';
  return savedPhone().id && Notification.permission === 'granted' ? 'on' : 'off';
}

const snapshot = () => JSON.stringify({ state: phoneState(), ...savedPhone() });
const NOTHING = JSON.stringify({ state: 'off', withoutName: false });

export const useThisPhone = (): SavedPhone & { state: PhoneState } =>
  JSON.parse(useSyncExternalStore(followNotificationPreferences, snapshot, () => NOTHING));

/** The script that shows the messages. The browser looks for a new one each time FLUJO is opened. */
export async function phoneWorker(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register(WORKER, { updateViaCache: 'none' });
  return navigator.serviceWorker.ready;
}

const bytesOf = (key: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (sign) => sign.charCodeAt(0));

function isFor(subscription: PushSubscription, key: Uint8Array): boolean {
  const own = subscription.options.applicationServerKey;
  return own !== null && new Uint8Array(own).every((byte, at) => byte === key[at]);
}

async function subscriptionFor(publicKey: string): Promise<PushSubscription> {
  const { pushManager } = await phoneWorker();
  const key = bytesOf(publicKey);
  const known = await pushManager.getSubscription();
  if (known && isFor(known, key)) return known;
  await known?.unsubscribe();
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

/** The browser of the phone said no, not FLUJO. */
export class BrowserRefusal extends Error {}

function choicesNow(language: string): PhoneChoices {
  const { sound, always } = notificationPreferences();
  return { language, sound, always, withoutName: savedPhone().withoutName };
}

let last: Promise<unknown> = Promise.resolve();

/** One change after the other, so that a phone that was just turned off is not taken in again. */
function inTurn(task: () => Promise<void>): Promise<void> {
  const done = last.then(task, task);
  last = done;
  return done;
}

/** Says to FLUJO where this phone is told, and how. The page shows a choice as made once FLUJO has it. */
async function register(publicKey: string, language: string, change: Partial<PhoneChoices> = {}): Promise<void> {
  const subscription = await subscriptionFor(publicKey).catch((cause) => {
    throw new BrowserRefusal(cause instanceof Error ? cause.message : String(cause));
  });
  const { endpoint, keys } = subscription.toJSON() as PhoneRegistration['address'];
  const choices = { ...choicesNow(language), ...change };
  const registration: PhoneRegistration = { address: { endpoint, keys }, name: await nameOfPhone(), choices, before: savedPhone().id };
  const { id } = await request<{ id: string }>(PHONES, 'PUT', registration);
  const { sound, always, withoutName } = choices;
  saveNotificationPreferences({ sound, always });
  savePhone({ id, withoutName });
}

/** Has to run in the touch itself: only then the browser asks the person. Returns whether they allowed it. */
export async function turnOn(publicKey: string, language: string): Promise<boolean> {
  const isAllowed = await Notification.requestPermission() === 'granted';
  if (isAllowed) await inTurn(() => register(publicKey, language));
  tellPreferencesChanged();
  return isAllowed;
}

export const choose = (change: Partial<PhoneChoices>, publicKey: string, language: string): Promise<void> =>
  inTurn(() => register(publicKey, language, change));

async function forget(): Promise<void> {
  savePhone({ id: undefined });
  const registration = await navigator.serviceWorker.getRegistration();
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
}

/** Another phone of the person, or without an id this one. */
export const turnOff = (id?: string): Promise<void> => inTurn(async () => {
  const phone = id ?? savedPhone().id;
  if (!phone) return;
  await request(`${PHONES}/${phone}`, 'DELETE');
  if (savedPhone().id === phone) await forget();
});

/**
 * On opening FLUJO: takes over what changed on this phone, such as a new address from its maker. A phone that was
 * turned off elsewhere, or whose person signed out, stays off.
 */
export const renew = (language: string): Promise<void> => inTurn(async () => {
  const { id } = savedPhone();
  if (!id || phoneState() !== 'on') return;
  const { phones, publicKey = '' } = await request<PhonesView>(PHONES_WITH_KEY);
  const isKnown = phones.some((phone) => phone.id === id);
  if (isKnown || !await isForNow(publicKey)) await register(publicKey, language);
  else await forget();
});

/** Whether the browser still has the messages of this FLUJO. With other keys FLUJO lost them, and nobody turned them off. */
async function isForNow(publicKey: string): Promise<boolean> {
  const { pushManager } = await phoneWorker();
  const known = await pushManager.getSubscription();
  return known !== null && isFor(known, bytesOf(publicKey));
}
