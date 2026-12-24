import type { TranslationKey } from '@/frontend/i18n/messages';

type Translate = (key: TranslationKey) => string;

const isWhole = (value: string, from: number, to: number) => {
  const number = Number(value);
  return value.trim() !== '' && Number.isInteger(number) && number >= from && number <= to;
};

const MINUTE_MS = 60_000;

/** An agent may set a pause of a few seconds itself, so parts of a minute count too. */
export const pauseInputValue = (ms: number) => String(Math.round(ms / MINUTE_MS * 100) / 100);
export const pauseFromInput = (minutes: string) => Math.round(Number(minutes) * MINUTE_MS);
export const pauseProblem = (value: string, t: Translate) => (
  value.trim() !== '' && Number(value) >= 0.2 && Number(value) <= 10_080 ? undefined : t('personas.goal.cadenceInvalid')
);
export const dailyLimitProblem = (value: string, t: Translate) => (
  !value || isWhole(value, 1, 10_000) ? undefined : t('personas.goal.dailyLimitInvalid')
);
export const sessionLimitProblem = (value: string, t: Translate) => (
  !value || isWhole(value, 1, Number.MAX_SAFE_INTEGER) ? undefined : t('personas.goal.maxRoundsInvalid')
);
