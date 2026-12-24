import type { TranslationKey } from '@/frontend/i18n/messages';

type Translate = (key: TranslationKey) => string;

const isWhole = (value: string, from: number, to: number) => {
  const number = Number(value);
  return value.trim() !== '' && Number.isInteger(number) && number >= from && number <= to;
};

export const pauseProblem = (value: string, t: Translate) => (
  isWhole(value, 10, 604_800) ? undefined : t('personas.goal.cadenceInvalid')
);
export const dailyLimitProblem = (value: string, t: Translate) => (
  !value || isWhole(value, 1, 10_000) ? undefined : t('personas.goal.dailyLimitInvalid')
);
export const sessionLimitProblem = (value: string, t: Translate) => (
  !value || isWhole(value, 1, Number.MAX_SAFE_INTEGER) ? undefined : t('personas.goal.maxRoundsInvalid')
);
