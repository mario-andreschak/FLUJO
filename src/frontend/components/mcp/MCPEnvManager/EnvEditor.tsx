'use client';

import { useEffect, useRef, useState } from 'react';
import { Stack } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import ValueRows from '@/frontend/components/shared/values/ValueRows';
import {
  changesBetween, problemOf, rowsOf, valuesOf, type SavedValues, type ValueChanges, type ValuePlace, type ValueRow, type Values,
} from '@/frontend/components/shared/values/valuesInRows';

export type { ValueChanges as EnvChanges } from '@/frontend/components/shared/values/valuesInRows';

/** Named values with one Save, because an app starts anew with them. */
export default function EnvEditor({ serverName, initialEnv, draft, place = 'env', canRename = false, missing, onDraft, onSave }: {
  /** Whose values these are, for a screen reader. */
  serverName: string;
  initialEnv: Values;
  draft?: readonly ValueRow[];
  place?: ValuePlace;
  canRename?: boolean;
  missing?: readonly string[];
  onDraft?: (rows: readonly ValueRow[] | undefined) => void;
  /** Rejects when it was not saved; then everything stays as typed. */
  onSave: (values: SavedValues, changes: ValueChanges) => Promise<void>;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState(() => draft ?? rowsOf(initialEnv, place));
  const [isEdited, setIsEdited] = useState(draft !== undefined);
  const [isSaving, setIsSaving] = useState(false);
  const resetRows = () => { setRows(rowsOf(initialEnv, place)); setIsEdited(false); };
  const startOver = () => { resetRows(); onDraft?.(undefined); };
  const saved = JSON.stringify(initialEnv);
  useResetOnChange(saved, resetRows);
  const lastSaved = useRef(saved);
  useEffect(() => {
    if (lastSaved.current === saved) return;
    lastSaved.current = saved;
    onDraft?.(undefined);
  }, [saved, onDraft]);
  const canSave = rows.every(row => !row.isLost && !problemOf(rows, row, place));

  const save = async () => {
    if (!canSave) return;
    setIsSaving(true);
    try {
      await onSave(valuesOf(rows), changesBetween(initialEnv, rows));
      setIsEdited(false);
      onDraft?.(undefined);
    } catch {
      setIsEdited(true);
    }
    setIsSaving(false);
  };

  return (
    <Stack
      component="form"
      noValidate
      aria-label={serverName}
      spacing={2}
      onSubmit={event => { event.preventDefault(); void save(); }}
    >
      <ValueRows rows={rows} place={place} canRename={canRename} missing={missing} onChange={next => { setRows(next); setIsEdited(true); onDraft?.(next); }} />
      {isEdited && (
        <Stack direction="row" spacing={1}>
          <MainButton type="submit" loading={isSaving} disabled={!canSave}>{t('values.save')}</MainButton>
          <QuietButton onClick={startOver}>{t('common.cancel')}</QuietButton>
        </Stack>
      )}
    </Stack>
  );
}
