import { FLEET_CREATION_STEPS, type FleetCreationStep } from '@/shared/types/fleet';

/** One soft ring around a waking machine: its size (times the machine's radius) and how strongly it shows. */
export interface Ripple {
  scale: number;
  alpha: number;
}

/** One slow breath of a waking machine. */
export const WAKE_PERIOD_MS = 2_600;

const wrap = (value: number) => ((value % 1) + 1) % 1;

/**
 * Rings that drift out from a waking machine and fade, like a slow sunrise; one still ring when the person asked for
 * less motion.
 */
export function wakeRipples(time: number, still: boolean, count = 2): Ripple[] {
  if (still) return [{ scale: 1.45, alpha: 0.45 }];
  return Array.from({ length: count }, (_, index) => {
    const phase = wrap(time / WAKE_PERIOD_MS + index / count);
    return { scale: 1.15 + phase * 1.1, alpha: 0.5 * (1 - phase) * Math.min(1, phase * 5) };
  });
}

/** How bright a waking machine glows (0.7 to 1): it slowly brightens and dims instead of blinking. */
export function wakeBrightness(time: number, still: boolean): number {
  if (still) return 0.9;
  return 0.85 + 0.15 * Math.sin((time / WAKE_PERIOD_MS) * Math.PI * 2);
}

/** How far a machine being built has come, from just started to finished (0 to 1). */
export function buildProgress(step: FleetCreationStep): number {
  const index = FLEET_CREATION_STEPS.indexOf(step);
  return index < 0 ? 0 : (index + 1) / FLEET_CREATION_STEPS.length;
}

/** The arc that shows building progress: from the top, clockwise. */
export function progressArc(progress: number): { start: number; end: number } {
  const start = -Math.PI / 2;
  return { start, end: start + Math.PI * 2 * Math.min(1, Math.max(0, progress)) };
}
