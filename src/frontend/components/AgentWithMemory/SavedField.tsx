"use client";

import React from 'react';
import { Field, type FieldProps } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';

export interface SavedFieldProps extends Omit<FieldProps, 'value' | 'onChange' | 'onBlur' | 'error'> {
  stored: string;
  save: (value: string) => Promise<unknown>;
  /** What is wrong with the value; then it is not saved yet. */
  problem?: (value: string) => string | undefined;
}

/** A field that saves itself while typing and says at the field when that did not work. */
export default function SavedField({ stored, save, problem, ...props }: SavedFieldProps) {
  const { t } = useI18n();
  const { value, change, flush, failure } = useSavedValue(stored, save, (next) => !problem?.(next));
  return (
    <Field
      {...props}
      value={value}
      onChange={(event) => change(event.target.value)}
      onBlur={flush}
      error={problem?.(value) ?? (failure ? t('agentPage.notSavedYet') : undefined)}
    />
  );
}
