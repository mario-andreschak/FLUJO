'use client';

import { MenuItem } from '@mui/material';
import { Field, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTyping } from './useTyping';
import styles from './Setup.module.css';

export function Choice({ label, help, value, standard, choices, onChange }: {
  label: string;
  help?: string;
  value: string | undefined;
  /** What counts while nothing is chosen. */
  standard: string;
  choices: ReadonlyArray<{ value: string; name: string }>;
  onChange: (value: string | undefined) => void;
}) {
  return (
    <SettingRow label={label} description={help}>
      {({ id, labelId }) => (
        <Field
          isLabelHidden
          label={label}
          select
          size="small"
          id={id}
          className={styles.select}
          value={value ?? ''}
          onChange={event => onChange(event.target.value || undefined)}
          slotProps={{ select: { labelId, displayEmpty: true } }}
        >
          <MenuItem value="">{standard}</MenuItem>
          {choices.map(choice => <MenuItem key={choice.value} value={choice.value}>{choice.name}</MenuItem>)}
        </Field>
      )}
    </SettingRow>
  );
}

/** "5.000" and "5,000" are five thousand. */
export const wholeOf = (text: string) => Number(text.replace(/[.,\s](?=\d{3}(?!\d))/g, ''));

/** A number one types. It is never saved while it is out of range. */
export function NumberChoice({ label, help, value, standard, inputMode, read, isRight, wrong, onChange }: {
  label: string;
  help?: string;
  value: number | undefined;
  /** What counts while the field is empty. */
  standard: string;
  inputMode: 'decimal' | 'numeric';
  read: (text: string) => number;
  isRight: (value: number) => boolean;
  wrong: string;
  onChange: (value: number | undefined) => Promise<boolean>;
}) {
  const { t, formatNumber } = useI18n();
  const isAllowed = (text: string) => !text.trim() || isRight(read(text));
  const typing = useTyping({
    value: value === undefined ? '' : formatNumber(value, { useGrouping: false, maximumFractionDigits: 20 }),
    isRight: isAllowed,
    onSave: async text => {
      const next = text.trim() ? read(text) : undefined;
      return next === value || onChange(next);
    },
  });
  const isWrong = !isAllowed(typing.text);
  return (
    <SettingRow label={label} description={help}>
      {({ id }) => (
        <Field
          isLabelHidden
          label={label}
          size="small"
          id={id}
          className={styles.select}
          value={typing.text}
          placeholder={standard}
          error={isWrong ? wrong : typing.isRefused && t('chat.setup.instructionsNotSaved')}
          onChange={event => typing.type(event.target.value)}
          onBlur={typing.leave}
          slotProps={{ htmlInput: { inputMode } }}
        />
      )}
    </SettingRow>
  );
}
