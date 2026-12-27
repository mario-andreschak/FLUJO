"use client";

import React from 'react';
import { Field, type FieldProps } from '@/frontend/components/ui';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { useAgentPage } from './AgentContext';
import NotSaved from '@/frontend/components/shared/NotSaved';

export interface SavedFieldProps extends Omit<FieldProps, 'value' | 'onChange' | 'onBlur' | 'error'> {
  /** What it is of this agent. Until it is stored, the text is kept under this name. */
  field: string;
  stored: string;
  save: (value: string) => Promise<unknown>;
  /** What is wrong with the value; then it is not saved yet. */
  problem?: (value: string) => string | undefined;
}

/** A field that saves itself while typing and says at the field when that did not work. */
export default function SavedField({ field, stored, save, problem, ...props }: SavedFieldProps) {
  const { id } = useAgentPage();
  const { value, change, flush, failure } = useSavedValue(`${id}/${field}`, stored, save, (next) => !problem?.(next));
  return (
    <Field
      {...props}
      value={value}
      onChange={(event) => change(event.target.value)}
      onBlur={flush}
      error={problem?.(value) ?? (failure ? <NotSaved cause={failure} /> : undefined)}
    />
  );
}
