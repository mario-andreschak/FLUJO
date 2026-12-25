import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FleetPowerMode, FleetProvider } from '@/shared/types/fleet';

export const MIN_IDLE_MINUTES = 1;
export const MAX_IDLE_MINUTES = 1440;

/** The minutes a person typed, when they are a usable number; empty or out-of-range text waits until the field is left. */
export function typedIdleMinutes(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const minutes = Number(text);
  return minutes >= MIN_IDLE_MINUTES && minutes <= MAX_IDLE_MINUTES ? minutes : null;
}

export function clampIdleMinutes(text: string, fallback: number): number {
  const minutes = Math.round(Number(text));
  if (!text.trim() || !Number.isFinite(minutes)) return fallback;
  return Math.max(MIN_IDLE_MINUTES, Math.min(MAX_IDLE_MINUTES, minutes));
}

/** What each power mode means at each provider, including what changes while this computer is off. */
export const POWER_HELP: Record<FleetProvider, Record<FleetPowerMode, TranslationKey>> = {
  docker: { 'sleep-when-idle': 'fleet.power.help.sleep.docker', 'always-on': 'fleet.power.help.always.docker' },
  modal: { 'sleep-when-idle': 'fleet.power.help.sleep.modal', 'always-on': 'fleet.power.help.always.modal' },
  runpod: { 'sleep-when-idle': 'fleet.power.help.sleep.runpod', 'always-on': 'fleet.power.help.always.paid' },
  fly: { 'sleep-when-idle': 'fleet.power.help.sleep.fly', 'always-on': 'fleet.power.help.always.paid' },
};
