"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Field, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import type { NoteActions } from './useNoteActions';

interface Pair {
  note: MemoryItem;
  other: MemoryItem;
}

function Decide({ pair: { note, other }, decide, onClose }: { pair: Pair; decide: NoteActions['decide']; onClose: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const choose = (keep: 'this' | 'other' | 'both', label: string) => {
    onClose();
    void decide(note, other, keep, reason.trim() || label);
  };
  const choice = (item: MemoryItem, keep: 'this' | 'other') => (
    <Stack useFlexGap spacing={0.5} sx={{ alignItems: 'flex-start', borderTop: 1, borderColor: 'divider', pt: 2 }}>
      <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.content}</Typography>
      <QuietButton sx={{ ml: -1.5 }} onClick={() => choose(keep, t('agentPage.memory.keepOnly'))}>{t('agentPage.memory.keepOnly')}</QuietButton>
    </Stack>
  );
  return (
    <Stack useFlexGap spacing={2}>
      <Typography color="textSecondary">{t('agentPage.memory.decideHelp')}</Typography>
      {choice(note, 'this')}
      {choice(other, 'other')}
      <Field label={t('agentPage.memory.why')} value={reason} onChange={({ target }) => setReason(target.value)} multiline />
      <QuietButton sx={{ alignSelf: 'flex-start', ml: -1.5 }} onClick={() => choose('both', t('agentPage.memory.keepBoth'))}>{t('agentPage.memory.keepBoth')}</QuietButton>
    </Stack>
  );
}

export default function DecideSheet({ pair, decide, onClose }: { pair: Pair | null; decide: NoteActions['decide']; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet open={pair !== null} title={t('agentPage.memory.decideTitle')} onClose={onClose}>
      {pair ? <Decide pair={pair} decide={decide} onClose={onClose} /> : null}
    </Sheet>
  );
}
