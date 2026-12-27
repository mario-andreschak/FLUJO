"use client";

import React, { useState } from 'react';
import { Box, MenuItem, Select, Switch, type TextFieldProps, Typography } from '@mui/material';
import NotSaved from '@/frontend/components/shared/NotSaved';
import { Field, SettingRow, type SettingRowIds, type SettingRowProps } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { SAVES_ITSELF } from '@/frontend/services/pageBuild';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';

const SAVED_SHOWS_MS = 2_500;

interface SavedRowProps<Value> extends Pick<SettingRowProps, 'description'> {
  label: string;
  /** Until it is saved, what the person chose is kept under this name. */
  name: string;
  stored: Value;
  /** Answers `false` when the choice still needs something else from the person before it is saved. */
  save: (value: Value) => Promise<unknown>;
}

interface RowProps<Value> extends SavedRowProps<Value> {
  /** Text is saved when the field is left, and stays when FLUJO says no, so it can be corrected. A choice goes back to what counts. */
  isTyped?: boolean;
  problemOf?: (value: Value) => string | undefined;
  children: (row: { value: Value; change: (value: Value) => void; flush: () => void; hasProblem: boolean } & SettingRowIds) => React.ReactNode;
}

/** A setting that saves itself and says so where it stands. */
function SavedRow<Value>({ name, label, description, stored, save, isTyped = false, problemOf, children }: RowProps<Value>) {
  const { t } = useI18n();
  const [isSaved, setIsSaved] = useState(false);
  const [refusal, setRefusal] = useState<unknown>();
  useTimeout(() => setIsSaved(false), isSaved ? SAVED_SHOWS_MS : null);
  const { value, change, flush, failure } = useSavedValue(`settings/${name}`, stored, async (next: Value) => {
    setRefusal(undefined);
    try {
      setIsSaved(await save(next) !== false);
    } catch (cause) {
      if (isTyped || mayWorkLater(cause)) throw cause;
      setRefusal(cause);
    }
  }, (next) => !problemOf?.(next), isTyped);

  const wentWrong = failure ?? refusal;
  const problem = problemOf?.(value);

  return (
    <SettingRow
      label={label}
      description={description || problem || wentWrong ? (
        <>
          {description}
          {problem ? <Typography component="span" variant="inherit" role="alert" color="error" sx={{ display: 'block' }}>{problem}</Typography>
            : wentWrong ? <NotSaved cause={wentWrong} /> : null}
        </>
      ) : undefined}
    >
      {(ids) => (
        <Box {...{ [SAVES_ITSELF]: true }} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', maxWidth: '100%' }}>
          <Typography component="span" role="status" variant="body2" color="textSecondary" sx={{ '&:not(:empty)': { mr: 1.5 } }}>
            {isSaved && !problem && !wentWrong ? t('settings.save.saved') : ''}
          </Typography>
          {children({
            value,
            change: (next) => {
              setIsSaved(false);
              setRefusal(undefined);
              change(next);
            },
            flush,
            hasProblem: Boolean(problem || wentWrong),
            ...ids,
          })}
        </Box>
      )}
    </SettingRow>
  );
}

export function SwitchRow({ disabled, ...row }: SavedRowProps<boolean> & { disabled?: boolean }) {
  return (
    <SavedRow {...row}>
      {({ value, change, flush, id, descriptionId }) => (
        <Switch
          checked={value}
          disabled={disabled}
          onChange={(_event, checked) => {
            change(checked);
            flush();
          }}
          slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
        />
      )}
    </SavedRow>
  );
}

export interface Choice<Value extends string | number> {
  value: Value;
  label: string;
}

export function ChoiceRow<Value extends string | number>({ options, disabled, ...row }: SavedRowProps<Value> & {
  options: readonly Choice<Value>[];
  disabled?: boolean;
}) {
  return (
    <SavedRow {...row}>
      {({ value, change, flush, id, labelId, descriptionId }) => (
        <Select
          id={id}
          labelId={labelId}
          name={row.name}
          value={value}
          disabled={disabled}
          displayEmpty
          onChange={({ target }) => {
            change(target.value as Value);
            flush();
          }}
          SelectDisplayProps={{ 'aria-describedby': descriptionId }}
          MenuProps={{ slotProps: { paper: { sx: { maxWidth: 'min(480px, calc(100vw - 32px))' } } } }}
          sx={{ minWidth: 180, maxWidth: 'min(320px, 100%)', '& .MuiSelect-select.MuiSelect-select': { whiteSpace: 'normal', overflowWrap: 'anywhere' } }}
        >
          {options.map((option) => (
            <MenuItem key={option.value} value={option.value} sx={{ whiteSpace: 'normal' }}>{option.label}</MenuItem>
          ))}
        </Select>
      )}
    </SavedRow>
  );
}

export type TextRowProps = SavedRowProps<string>
  & Pick<RowProps<string>, 'problemOf'>
  & Pick<TextFieldProps, 'placeholder' | 'disabled' | 'type'>
  & { inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode']; width?: number };

export function TextRow({ placeholder, disabled, type, inputMode, width = 320, ...row }: TextRowProps) {
  return (
    <SavedRow {...row} isTyped>
      {({ value, change, flush, hasProblem, id, descriptionId }) => (
        <Field
          isLabelHidden
          label={row.label}
          id={id}
          name={row.name}
          value={value}
          type={type}
          placeholder={placeholder}
          disabled={disabled}
          error={hasProblem}
          onChange={({ target }) => change(target.value)}
          onBlur={flush}
          onKeyDown={({ key }) => { if (key === 'Enter') flush(); }}
          slotProps={{ htmlInput: { inputMode, spellCheck: false, 'aria-describedby': descriptionId } }}
          sx={{ width, maxWidth: '100%' }}
        />
      )}
    </SavedRow>
  );
}
