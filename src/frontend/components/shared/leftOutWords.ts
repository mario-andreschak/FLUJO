import { secretWords } from '@/frontend/components/Fleet/secretWords';
import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { LeftOutReason, LeftOutValue } from '@/shared/types/teamCopy';

const WHAT_TO_DO: Record<LeftOutReason, TranslationKey> = {
  secret: 'teamCopy.left.secret',
  address: 'teamCopy.left.address',
  folder: 'teamCopy.left.folder',
  signIn: 'teamCopy.left.signIn',
  variable: 'teamCopy.left.variable',
  keyElsewhere: 'problem.ai-key-needed',
};

/** A rule or a step holds values of its own: `Step "Think": environment variable TOKEN`. */
const HOLDER = /^(Tool preset|Rule|Step "([^]*)")(?:: ([^:]+))?$/;

export function leftOutPlace(field: string, t: Translator): string {
  const [, holder, step, part] = HOLDER.exec(field) ?? [];
  if (!holder) return secretWords(field, t);
  const where = step === undefined ? secretWords(holder, t) : t('teamCopy.place.step', { name: step });
  return part ? `${where}: ${secretWords(part.charAt(0).toUpperCase() + part.slice(1), t)}` : where;
}

export const leftOutHint = ({ why, hint, place = '' }: LeftOutValue, t: Translator) => WHAT_TO_DO[why] ? t(WHAT_TO_DO[why], { place }) : hint;
