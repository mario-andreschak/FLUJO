'use client';

import { useState } from 'react';
import { Alert, List } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { changedItem } from '@/frontend/components/Fleet/settingNames';
import { ItemRow, Section } from '@/frontend/components/ui';
import { changeLine } from './changeWords';
import MachineChangeSheet from './MachineChangeSheet';
import { useMachineChangesState } from './machineChanges';

/** Everything other machines' work changed here and the person has not settled, also deleted items and project folders. */
export default function MachineChangesList({ onNotice }: { onNotice: (text: string) => void }) {
  const { t, formatNearTime } = useI18n();
  const { changes, stale } = useMachineChangesState();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = changes.find(change => change.id === openId);
  if (changes.length === 0) return null;
  return (
    <Section title={t('machineChange.listTitle', { count: changes.length })}>
      {stale && <Alert severity="warning" sx={{ mb: 1 }}>{t('machineChange.stale')}</Alert>}
      <List disablePadding sx={{ mx: -1 }}>
        {changes.map(change => (
          <li key={change.id}>
            <ItemRow primary={changedItem(change, t)} secondary={changeLine(change, t, formatNearTime)} onSelect={() => setOpenId(change.id)} />
          </li>
        ))}
      </List>
      {open && <MachineChangeSheet key={open.id} change={open} onClose={() => setOpenId(null)} onNotice={onNotice} />}
    </Section>
  );
}
