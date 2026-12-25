"use client";

import { useSyncExternalStore } from 'react';
import { readUiPreference, writeUiPreference } from '@/frontend/hooks/useUiPreference';

export type NotificationPermissionState = NotificationPermission | 'unavailable';

export interface NotificationPreferences {
  wanted: boolean;
  /** Also while the person uses FLUJO, though not about the chat they look at. */
  always: boolean;
  sound: boolean;
}

const KEY = 'flujo-ui:notifications';
const CHANGED = 'flujo:notifications-changed';
const USUAL: NotificationPreferences = { wanted: true, always: false, sound: true };

/** Browsers allow notifications only on this computer and at secure addresses, and those on Android not from a page. */
export function notificationPermission(): NotificationPermissionState {
  if (typeof window === 'undefined' || !window.isSecureContext || !('Notification' in window)) return 'unavailable';
  return navigator.userAgent.includes('Android') ? 'unavailable' : Notification.permission;
}

export function notificationPreferences(): NotificationPreferences {
  return { ...USUAL, ...readUiPreference<Partial<NotificationPreferences>>(KEY, {}) };
}

export function saveNotificationPreferences(change: Partial<NotificationPreferences>): void {
  writeUiPreference(KEY, { ...notificationPreferences(), ...change });
  window.dispatchEvent(new Event(CHANGED));
}

/** The browser asks the person. Until they answer, nothing changes. */
export async function askForNotifications(): Promise<NotificationPermissionState> {
  if (notificationPermission() === 'default') await Notification.requestPermission();
  window.dispatchEvent(new Event(CHANGED));
  return notificationPermission();
}

function subscribe(onChange: () => void): () => void {
  let permission: PermissionStatus | undefined;
  let isOver = false;
  window.addEventListener(CHANGED, onChange);
  window.addEventListener('storage', onChange);
  navigator.permissions?.query({ name: 'notifications' }).then((status) => {
    if (isOver) return;
    permission = status;
    status.addEventListener('change', onChange);
  }, () => undefined);
  return () => {
    isOver = true;
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener('storage', onChange);
    permission?.removeEventListener('change', onChange);
  };
}

const snapshot = () => JSON.stringify({ permission: notificationPermission(), ...notificationPreferences() });
const NOTHING = JSON.stringify({ permission: 'unavailable', ...USUAL });

export function useNotificationPreferences(): NotificationPreferences & { permission: NotificationPermissionState } {
  return JSON.parse(useSyncExternalStore(subscribe, snapshot, () => NOTHING));
}
