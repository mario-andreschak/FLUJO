'use client';

import type { ReactNode } from 'react';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { freeName } from '@/shared/apiNames';
import { signInNameFrom } from '@/shared/types/accountRules';

/** The name a person signs in with, made from what somebody typed: the second Kim signs in as "kim-2". */
export function freeSignInName(typed: string, takenNames: readonly string[]): string {
  const wanted = signInNameFrom(typed);
  return wanted && freeName(wanted, name => takenNames.includes(name));
}

/** Says at once that somebody else has the name, and offers a free one. */
export default function SignInNameField({ value, takenNames, error, disabled, onChange }: {
  value: string;
  /** Of everybody else. */
  takenNames: readonly string[];
  error?: ReactNode;
  disabled?: boolean;
  onChange: (name: string) => void;
}) {
  const { t } = useI18n();
  const free = freeSignInName(value, takenNames);
  const isTaken = free !== signInNameFrom(value);
  return (
    <div>
      <Field
        label={t('people.name.signIn')}
        help={t('people.name.signIn.help')}
        value={value}
        disabled={disabled}
        autoComplete="off"
        error={isTaken ? t('problem.SIGN_IN_NAME_TAKEN') : error}
        onChange={event => onChange(event.target.value)}
      />
      {isTaken && <QuietButton size="small" onClick={() => onChange(free)}>{t('people.name.useFree', { name: free })}</QuietButton>}
    </div>
  );
}
