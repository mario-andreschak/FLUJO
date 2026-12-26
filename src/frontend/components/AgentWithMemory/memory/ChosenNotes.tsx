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
export default function ChosenNotes({ notes, total, onMore, actions, children }: {
  /** The first of `total`. */
  notes: readonly MemoryItem[];
  total: number;
  onMore: (wanted: number) => void;
  actions: readonly NoteAction[];
  children: (note: MemoryItem, chosen: boolean, onChoose: (chosen: boolean) => void) => React.ReactNode;
}) {
  const { t } = useI18n();
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const chosen = notes.filter(({ id }) => ids.has(id));
  const isAllChosen = chosen.length === total;
  const [waitsForRest, setWaitsForRest] = useState(false);
  if (waitsForRest && notes.length >= total) {
    setWaitsForRest(false);
    setIds(new Set(notes.map(({ id }) => id)));
  }
  const chooseAll = () => {
    if (notes.length < total) onMore(Number.MAX_SAFE_INTEGER);
    setWaitsForRest(true);
  };
  const choose = (id: string, on: boolean) => setIds((current) => {
    const next = new Set(current);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });
  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, ml: -1 }}>
        <QuietButton size="small" loading={waitsForRest} onClick={() => (isAllChosen ? setIds(new Set()) : chooseAll())}>
          {t(isAllChosen ? 'agentPage.memory.chooseNone' : 'agentPage.memory.chooseAll')}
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
      <LongList items={notes} total={total} onMore={onMore} itemKey={({ id }) => id}>
        {(note) => children(note, ids.has(note.id), (on) => choose(note.id, on))}
      </LongList>
    </>
  );
}
