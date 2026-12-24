'use client';

import { useState } from 'react';
import { Field, type FieldProps } from '@/frontend/components/ui';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';

/** A number that is saved when it is one in range. Until then the person's text stays as typed, with what is wrong. */
export default function NumberField({ value, min, max, wrong, onNumber, ...field }: Omit<FieldProps, 'value' | 'onChange' | 'error'> & {
  value: number | undefined;
  min: number;
  max?: number;
  wrong: string;
  onNumber: (value: number | null) => void;
}) {
  const [text, setText] = useState(value?.toString() ?? '');
  const isNumber = (typed: string) => Number.isFinite(Number(typed)) && Number(typed) >= min && Number(typed) <= (max ?? Infinity);
  const isWrong = text.trim() !== '' && !isNumber(text);
  useResetOnChange(value, next => {
    if (!isWrong && (text.trim() === '' ? undefined : Number(text)) !== next) setText(next?.toString() ?? '');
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
        if (typed.trim() === '') onNumber(null);
        else if (isNumber(typed)) onNumber(Number(typed));
      }}
    />
  );
}
