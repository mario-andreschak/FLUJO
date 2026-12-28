'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import ValueRows from '@/frontend/components/shared/values/ValueRows';
import { problemOf, rowsOf, valuesOf, type ValuePlace } from '@/frontend/components/shared/values/valuesInRows';
import { Field, MainButton, SheetFooter } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import ConnectionFields from '../ConnectionFields';
import { connectionChanges, connectionDraftOf, problemsOf } from '../connectionDraft';
import AddFailed from './AddFailed';
import type { NewApp } from './offers';

const placeOf = (way: string): ValuePlace => way === 'stdio' ? 'env' : 'headers';

/** The whole technical form, for a person who knows how the app is reached. */
export default function MyselfPage({ onAdd }: { onAdd: (app: NewApp) => Promise<void> }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [draft, setDraft] = useState(() => connectionDraftOf({}));
  const place = placeOf(draft.way);
  const [rows, setRows] = useState(() => rowsOf({}, place));
  const [isAsked, setIsAsked] = useState(false);
  const adding = useDoing();
  const isReady = Boolean(name.trim()) && !problemsOf(draft).length && rows.every(row => !problemOf(rows, row, place));

  const add = () => {
    setIsAsked(true);
    if (!isReady) return;
    void adding.run(() => onAdd({ name: name.trim(), ...connectionChanges({}, draft), [place]: valuesOf(rows) } as NewApp));
  };

  return (
    <Stack component="form" noValidate spacing={2} onSubmit={event => { event.preventDefault(); add(); }}>
      <Field autoFocus name="name" label={t('apps.name')} error={isAsked && !name.trim() && t('apps.name.missing')} value={name} onChange={event => setName(event.target.value)} />
      <ConnectionFields draft={draft} problems={isAsked ? problemsOf(draft) : []} onChange={changes => setDraft(before => ({ ...before, ...changes }))} />
      <div>
        <Typography component="h4" sx={{ fontWeight: 570, mb: 1 }}>{t(place === 'env' ? 'apps.values' : 'apps.headers')}</Typography>
        <ValueRows rows={rows} place={place} onChange={setRows} />
      </div>
      <AddFailed reason={adding.failed} />
      <SheetFooter><MainButton type="submit" loading={adding.isBusy}>{t('common.add')}</MainButton></SheetFooter>
    </Stack>
  );
}
