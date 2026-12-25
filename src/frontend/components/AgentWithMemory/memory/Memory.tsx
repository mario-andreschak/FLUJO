"use client";

import React, { useMemo, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { EmptyState, Field, Fold, LongList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { writeAddress } from '@/frontend/hooks/useSearchOf';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import { useShownSection } from '../useShownSection';
import ChosenNotes from './ChosenNotes';
import ConfirmsByItself from './ConfirmsByItself';
import Copies from './Copies';
import DecideSheet from './DecideSheet';
import NoteRow from './NoteRow';
import { contradictions, newestVersion, noteGroups, searchNotes } from './notes';
import NoteSheet from './NoteSheet';
import { useNoteActions } from './useNoteActions';

export default function Memory({ section }: { section?: string }) {
  const { t, formatNumber } = useI18n();
  const { detail, hrefTo } = useAgentPage();
  const actions = useNoteActions();
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [pair, setPair] = useState<{ note: MemoryItem; other: MemoryItem } | null>(null);
  const [now] = useState(() => Date.now());
  const importantIds = detail.persona.coreMemoryItemIds;
  const byId = useMemo(() => new Map(detail.memoryItems.map((note) => [note.id, note])), [detail.memoryItems]);
  const all = useMemo(() => noteGroups(detail.memoryItems, importantIds), [detail.memoryItems, importantIds]);
  const shown = useMemo(() => noteGroups(searchNotes(detail.memoryItems, query), importantIds), [detail.memoryItems, importantIds, query]);
  useShownSection(section);

  const important = new Set(importantIds);
  const counted = (title: string, notes: readonly MemoryItem[]) => t('agentPage.counted', { title, count: formatNumber(notes.length) });
  const row = (note: MemoryItem, chosen?: boolean, onChoose?: (chosen: boolean) => void) => (
    <NoteRow
      note={note}
      now={now}
      important={important.has(note.id)}
      others={contradictions(note, byId)}
      actions={actions}
      chosen={chosen}
      onChoose={onChoose}
      onDecide={(other) => setPair({ note, other })}
    />
  );
  const nothing = Object.values(all).every((notes) => notes.length === 0);
  const noMatch = !nothing && Object.values(shown).every((notes) => notes.length === 0);
  const add = <QuietButton onClick={() => setAdding(true)}>{t('agentPage.memory.add')}</QuietButton>;
  const opened = section ? newestVersion(section, detail.memoryItems) : undefined;

  return (
    <Stack spacing={3}>
      {nothing ? (
        <EmptyState
          title={t('agentPage.memory.none')}
          description={t('agentPage.memory.noneHelp')}
          example={t('agentPage.memory.example')}
          action={add}
        />
      ) : (
        <>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-end', flexWrap: 'wrap', rowGap: 1 }}>
            <Stack sx={{ flex: '1 1 240px', maxWidth: 420 }}>
              <Field type="search" label={t('agentPage.memory.search')} value={query} onChange={({ target }) => setQuery(target.value)} />
            </Stack>
            {add}
          </Stack>
          <Typography role="status" color="textSecondary" sx={{ '&:empty': { display: 'none' } }}>
            {actions.progress ?? (noMatch ? t('agentPage.memory.noMatch') : null)}
          </Typography>
          <Copies notes={byId} merge={actions.merge} />
          {shown.look.length > 0 ? (
            <Section title={counted(t('agentPage.memory.look'), shown.look)} description={t('agentPage.memory.lookHelp')} anchor="look">
              <ChosenNotes
                notes={shown.look}
                actions={[
                  { key: 'keep', label: t('agentPage.memory.keep'), run: actions.keep },
                  { key: 'forget', label: t('agentPage.memory.forget'), run: actions.forget },
                ]}
              >
                {row}
              </ChosenNotes>
            </Section>
          ) : null}
          {shown.important.length > 0 ? (
            <Section title={counted(t('agentPage.memory.important'), shown.important)} description={t('agentPage.memory.importantHelp')}>
              <LongList items={shown.important} itemKey={({ id }) => id}>{(note) => row(note)}</LongList>
            </Section>
          ) : null}
          {shown.remembered.length > 0 ? (
            <Section title={counted(t('agentPage.memory.remembered'), shown.remembered)}>
              <ChosenNotes
                notes={shown.remembered}
                actions={[{ key: 'forget', label: t('agentPage.memory.forget'), run: actions.forget }]}
              >
                {row}
              </ChosenNotes>
            </Section>
          ) : null}
          {shown.forgotten.length > 0 ? (
            <Fold title={counted(t('agentPage.memory.forgotten'), shown.forgotten)} key={query ? 'found' : 'all'} defaultOpen={Boolean(query)}>
              <Typography color="textSecondary">{t('agentPage.memory.forgottenHelp')}</Typography>
              <ChosenNotes
                notes={shown.forgotten}
                actions={[{ key: 'back', label: t('ui.bringBack'), run: actions.bringBack }]}
              >
                {row}
              </ChosenNotes>
            </Fold>
          ) : null}
        </>
      )}
      <ConfirmsByItself />
      <NoteSheet
        open={adding || Boolean(opened)}
        note={opened}
        onClose={() => {
          setAdding(false);
          if (opened) writeAddress('replaceState', hrefTo({ tab: 'memory' }));
        }}
      />
      <DecideSheet pair={pair} decide={actions.decide} onClose={() => setPair(null)} />
    </Stack>
  );
}
