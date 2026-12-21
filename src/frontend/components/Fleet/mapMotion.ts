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

const LABEL_MARGIN = 6;
const LABEL_STEPS = 12;

/**
 * Where a ring's name tag sits: at its usual angle, or, when that point would cut the tag off at the edge of the
 * map (a phone shows only part of a ring), at the nearest point of the ring where the whole tag fits.
 */
export function ringLabelPoint(
  center: { x: number; y: number },
  radius: number,
  angle: number,
  tag: { width: number; height: number },
  view: { width: number; height: number },
): { x: number; y: number } {
  const pointAt = (at: number) => ({ x: center.x + Math.cos(at) * radius, y: center.y + Math.sin(at) * radius });
  const fits = (point: { x: number; y: number }) => point.x - tag.width / 2 >= LABEL_MARGIN
    && point.x + tag.width / 2 <= view.width - LABEL_MARGIN
    && point.y - tag.height / 2 >= LABEL_MARGIN
    && point.y + tag.height / 2 <= view.height - LABEL_MARGIN;
  for (let step = 0; step <= LABEL_STEPS; step += 1) {
    for (const sign of step === 0 ? [1] : [1, -1]) {
      const point = pointAt(angle + (sign * step * Math.PI) / LABEL_STEPS);
      if (fits(point)) return point;
    }
  }
  return pointAt(angle);
}
