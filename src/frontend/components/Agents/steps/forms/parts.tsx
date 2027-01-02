'use client';

import { useState } from 'react';
import { MenuItem, Switch } from '@mui/material';
import { CheckedField, Field, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isValidRunVarName } from '@/utils/shared/resolveRunVars';

/** One of a few ways. */
export function Choice<Value extends string>({ label, help, value, options, onChange }: {
  label: string;
  help?: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
}) {
  return (
    <Field select label={label} help={help} value={value} onChange={event => {
      const chosen = options.find(option => option.value === event.target.value);
      if (chosen) onChange(chosen.value);
    }}>
      {options.map(option => <MenuItem key={option.value} value={option.value} sx={{ whiteSpace: 'normal' }}>{option.label}</MenuItem>)}
    </Field>
  );
}

export function Toggle({ label, help, checked, onChange }: {
  label: string;
  help?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <SettingRow label={label} description={help}>
      {({ id, descriptionId }) => (
        <Switch id={id} checked={checked} onChange={(_event, next) => onChange(next)} slotProps={{ input: { 'aria-describedby': descriptionId } }} />
      )}
    </SettingRow>
  );
}

/** A text that is needed. An empty one is only called wrong after a person was there and left it empty. */
export function NeededText({ label, needed, value, onChange, placeholder, minRows }: {
  label: string;
  needed: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  minRows?: number;
}) {
  const [wasLeft, setWasLeft] = useState(false);
  return (
    <Field
      label={label}
      error={wasLeft && !value.trim() ? needed : undefined}
      value={value}
      placeholder={placeholder}
      multiline
      minRows={minRows}
      onChange={event => onChange(event.target.value)}
      onBlur={() => setWasLeft(true)}
    />
  );
}

/** A number, or nothing for what FLUJO does anyway. */
export function NumberValue({ value, min = 1, max, isWhole = true, isRequired = false, onChange, ...field }: {
  label: string;
  help?: string;
  wrong: string;
  value: number | undefined;
  min?: number;
  max?: number;
  isWhole?: boolean;
  placeholder?: string;
  isRequired?: boolean;
  onChange: (value: number | undefined) => void;
}) {
  return (
    <CheckedField<{ number: number | undefined }>
      {...field}
      inputMode={isWhole ? 'numeric' : 'decimal'}
      shown={value === undefined ? '' : String(value)}
      read={text => {
        if (!text.trim()) return isRequired ? null : { number: undefined };
        const number = Number(isWhole ? text : text.replace(',', '.'));
        return (isWhole ? Number.isInteger(number) : Number.isFinite(number)) && number >= min && (max === undefined || number <= max) ? { number } : null;
      }}
      onChange={({ number }) => onChange(number)}
    />
  );
}

/** The name under which something is kept for later steps, or nothing. */
export function SavedName({ value, onChange, ...field }: {
  label: string;
  help?: string;
  value: string | undefined;
  placeholder?: string;
  onChange: (value: string | undefined) => void;
}) {
  const { t } = useI18n();
  return (
    <CheckedField<{ name: string | undefined }>
      {...field}
      wrong={t('agentEdit.saved.wrongName')}
      shown={value ?? ''}
      read={text => !text.trim() ? { name: undefined } : isValidRunVarName(text.trim()) ? { name: text.trim() } : null}
      onChange={({ name }) => onChange(name)}
    />
  );
}
