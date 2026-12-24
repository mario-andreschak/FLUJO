'use client';

import { MenuItem } from '@mui/material';
import {
  type ElicitationField, type ElicitationValue,
} from '@/frontend/components/Chat/elicitationForm';
import { Field } from '@/frontend/components/ui';
import styles from './Cards.module.css';

const inputTypes: Partial<Record<ElicitationField['kind'], string>> = {
  email: 'email', uri: 'url', date: 'date', 'date-time': 'datetime-local', number: 'number', integer: 'number',
};

interface FormFieldProps {
  field: ElicitationField;
  isLong: boolean;
  isSecret: boolean;
  value: ElicitationValue;
  error?: string;
  onChange: (value: ElicitationValue) => void;
}

export function FormField({ field, isLong, isSecret, value, error, onChange }: FormFieldProps) {
  const { kind, label, description, required, options = [] } = field;
  if (kind === 'boolean') {
    return (
      <div>
        <label className={styles.choice}>
          <input type="checkbox" checked={value === true} onChange={event => onChange(event.target.checked)} />
          <span dir="auto">{label}</span>
        </label>
        {description && <p className={styles.small}>{description}</p>}
      </div>
    );
  }
  if (kind === 'multiselect') {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <fieldset className={styles.choices}>
        <legend dir="auto">{label}</legend>
        {description && <p className={styles.small}>{description}</p>}
        {options.map(option => (
          <label key={option.value} className={styles.choice}>
            <input
              type="checkbox"
              checked={chosen.includes(option.value)}
              onChange={event => onChange(event.target.checked
                ? [...chosen, option.value]
                : chosen.filter(other => other !== option.value))}
            />
            <span dir="auto">{option.label}</span>
          </label>
        ))}
        {error && <p className={styles.problem} role="alert">{error}</p>}
      </fieldset>
    );
  }
  return (
    <Field
      label={label}
      help={description}
      error={error}
      required={required}
      select={kind === 'select'}
      multiline={isLong}
      minRows={isLong ? 3 : undefined}
      maxRows={isLong ? 14 : undefined}
      type={isSecret ? 'password' : inputTypes[kind]}
      value={typeof value === 'string' ? value : ''}
      slotProps={{
        htmlInput: {
          min: field.minimum, max: field.maximum, minLength: field.minLength, maxLength: field.maxLength,
          step: kind === 'number' ? 'any' : undefined,
        },
      }}
      onChange={event => onChange(event.target.value)}
    >
      {kind === 'select' ? [
        ...(required ? [] : [<MenuItem key="" value="">–</MenuItem>]),
        ...options.map(option => <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>),
      ] : undefined}
    </Field>
  );
}
