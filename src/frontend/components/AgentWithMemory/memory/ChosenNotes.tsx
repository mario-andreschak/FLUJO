"use client";

import React, { useState } from 'react';
import { Box } from '@mui/material';
import { LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MemoryItem } from '@/shared/types/enduringAgent';

export interface NoteAction {
  key: string;
  label: string;
  /** Returns the notes it changed; the others stay chosen. */
  run: (notes: readonly MemoryItem[]) => Promise<readonly MemoryItem[]>;
}

/** A list in which several notes can be chosen and changed together. */
export default function ChosenNotes({ notes, actions, children }: {
  notes: readonly MemoryItem[];
  actions: readonly NoteAction[];
  children: (note: MemoryItem, chosen: boolean, onChoose: (chosen: boolean) => void) => React.ReactNode;
}) {
  const { t } = useI18n();
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const chosen = notes.filter(({ id }) => ids.has(id));
  const choose = (id: string, on: boolean) => setIds((current) => {
    const next = new Set(current);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });
  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, ml: -1 }}>
        <QuietButton size="small" onClick={() => setIds(chosen.length === notes.length ? new Set() : new Set(notes.map(({ id }) => id)))}>
          {t(chosen.length === notes.length ? 'agentPage.memory.chooseNone' : 'agentPage.memory.chooseAll')}
        </QuietButton>
        {chosen.length > 0 ? actions.map(({ key, label, run }) => (
          <QuietButton
            changes
            key={key}
            size="small"
            onClick={async () => {
              const changed = new Set((await run(chosen)).map(({ id }) => id));
              setIds((current) => new Set([...current].filter((id) => !changed.has(id))));
            }}
          >
            {t('agentPage.memory.withChosen', { action: label, count: chosen.length })}
          </QuietButton>
        )) : null}
      </Box>
      <LongList items={notes} itemKey={({ id }) => id}>
        {(note) => children(note, ids.has(note.id), (on) => choose(note.id, on))}
      </LongList>
    </>
  );
}
