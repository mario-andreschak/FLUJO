'use client';

import { useState } from 'react';
import { Field, type FieldProps } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { parseLocalizedNumber } from '@/frontend/i18n/parseNumber';

/** A number that is saved when it is one in range. Until then the person's text stays as typed, with what is wrong. */
export default function NumberField({ value, min, max = Infinity, isWhole = false, wrong, onNumber, ...field }: Omit<FieldProps, 'value' | 'onChange' | 'error'> & {
  value: number | undefined;
  min: number;
  max?: number;
  isWhole?: boolean;
  wrong: string;
  onNumber: (value: number | null) => void;
}) {
  const { locale, formatNumber } = useI18n();
  const textOf = (number: number | undefined) => number === undefined ? '' : formatNumber(number, { useGrouping: false, maximumFractionDigits: 20 });
  const [text, setText] = useState(() => textOf(value));
  const numberIn = (typed: string) => {
    const number = parseLocalizedNumber(locale, typed);
    return number !== undefined && number >= min && number <= max && (!isWhole || Number.isInteger(number)) ? number : undefined;
  };
  const isWrong = text.trim() !== '' && numberIn(text) === undefined;
  useResetOnChange(value, next => {
    if (!isWrong && numberIn(text) !== next) setText(textOf(next));
  });
  return (
    <Field
      {...field}
      value={text}
      error={isWrong ? wrong : undefined}
      slotProps={{ htmlInput: { inputMode: 'decimal' } }}
      onChange={event => {
        const typed = event.target.value;
        setText(typed);
        const number = numberIn(typed);
        if (typed.trim() === '') onNumber(null);
        else if (number !== undefined) onNumber(number);
      }}
    />
  );
}
