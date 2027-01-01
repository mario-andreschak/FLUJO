'use client';

import { useState, type ReactNode } from 'react';
import Field from './Field';

export interface CheckedFieldProps<Value> {
  label: ReactNode;
  help?: ReactNode;
  /** What is said while the text cannot be stored. */
  wrong: string;
  shown: string;
  /** The value of a text, `null` when it is none. */
  read: (text: string) => Value | null;
  onChange: (value: Value) => void;
  placeholder?: string;
  multiline?: boolean;
  minRows?: number;
  maxRows?: number;
  mono?: boolean;
  inputMode?: 'numeric' | 'decimal';
}

/** A text that must have a certain form. What is typed stays, and is stored once it has it. */
export default function CheckedField<Value>({ label, help, wrong, shown, read, onChange, placeholder, multiline, minRows, maxRows, mono, inputMode }: CheckedFieldProps<Value>) {
  const [typed, setTyped] = useState<string>();
  const isWrong = typed !== undefined && read(typed) === null;
  return (
    <Field
      label={label}
      help={help}
      error={isWrong ? wrong : undefined}
      value={typed ?? shown}
      placeholder={placeholder}
      multiline={multiline}
      minRows={minRows}
      maxRows={maxRows}
      slotProps={{ htmlInput: { inputMode, sx: mono ? { fontFamily: 'monospace' } : undefined, spellCheck: mono ? false : undefined } }}
      onChange={event => {
        setTyped(event.target.value);
        const value = read(event.target.value);
        if (value !== null) onChange(value);
      }}
      onBlur={() => { if (!isWrong) setTyped(undefined); }}
    />
  );
}
