/** When FLUJO keeps this computer from falling asleep while agents work. */
export const KEEP_AWAKE_CHOICES = ['plugged-in', 'always', 'never'] as const;
export type KeepAwake = (typeof KEEP_AWAKE_CHOICES)[number];

export const USUAL_KEEP_AWAKE: KeepAwake = 'plugged-in';

export const isKeepAwake = (value: unknown): value is KeepAwake => (KEEP_AWAKE_CHOICES as readonly unknown[]).includes(value);

export interface KeepAwakeView {
  keepAwake: KeepAwake;
  /** False on a server and in a container, which do not fall asleep by themselves. */
  mayFallAsleep: boolean;
}
