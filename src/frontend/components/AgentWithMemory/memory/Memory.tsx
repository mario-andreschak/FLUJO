"use client";

import React, { useCallback, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { EmptyState, Field, Fold, Found, LongList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { writeAddress } from '@/frontend/hooks/useSearchOf';
import { serverNow } from '@/frontend/services/serverClock';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { personasService } from '@/frontend/services/personas';
import type { MemoryItem, PersonaNoteGroup, PersonaNotes } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import PartWaits from '../PartWaits';
import { usePart } from '../usePart';
import { useShownSection } from '../useShownSection';
import ChosenNotes from './ChosenNotes';
import ConfirmsByItself from './ConfirmsByItself';
import Copies from './Copies';
import DecideSheet from './DecideSheet';
import NoteRow from './NoteRow';
import NoteSheet, { NOTHING_TYPED, type TypedNote } from './NoteSheet';
import { useNoteActions } from './useNoteActions';

const WRITING_PAUSE_MS = 200;

export default function Memory({ section }: { section?: string }) {
  const { t, formatNumber } = useI18n();
  const { id: agentId, detail, hrefTo } = useAgentPage();
  const actions = useNoteActions();
  const [words, setWords] = useState('');
  const [wanted, setWanted] = useState<Partial<Record<PersonaNoteGroup, number>>>({});
  const [adding, setAdding] = useState<TypedNote>();
  const [pair, setPair] = useState<{ note: MemoryItem; other: MemoryItem } | null>(null);
  const [now] = useState(serverNow);
  const query = useDebouncedValue(words.trim(), WRITING_PAUSE_MS);
  const readNotes = useCallback((asked: string) => personasService.notes(agentId, asked), [agentId]);
  const part = usePart({ q: query, note: section, ...wanted }, readNotes);
  const { value: shown } = part;
  useShownSection(section, Boolean(shown));

  const important = new Set(detail.persona.coreMemoryItemIds);
  const counted = (title: string, count: number) => t('agentPage.counted', { title, count: formatNumber(count) });
  const contradicts = new Map(Object.values(shown?.groups ?? {}).flatMap(({ notes }) => notes.map((one) => [one.note.id, one.contradicts])));
  const row = (note: MemoryItem, chosen?: boolean, onChoose?: (chosen: boolean) => void) => (
    <NoteRow
      note={note}
      now={now}
      important={important.has(note.id)}
      others={contradicts.get(note.id) ?? []}
      actions={actions}
      chosen={chosen}
      onChoose={onChoose}
      onDecide={(other) => setPair({ note, other })}
    />
  );
  const show = (group: PersonaNoteGroup, count: number) => setWanted((now) => ({ ...now, [group]: Math.max(now[group] ?? 0, count) }));
  const listOf = (group: PersonaNoteGroup, { count, notes }: PersonaNotes['groups'][PersonaNoteGroup]) => ({
    notes: notes.map(({ note }) => note),
    total: count,
    onMore: (more: number) => show(group, more),
  });
  const add = <QuietButton changes onClick={() => setAdding(NOTHING_TYPED)}>{t('agentPage.memory.add')}</QuietButton>;
  const opened = section ? shown?.opened : undefined;
  if (!shown) return <PartWaits part={part} />;
  const { look, important: pinned, remembered, forgotten } = shown.groups;
  const nothing = shown.total === 0;
  const noMatch = !nothing && Object.values(shown.groups).every(({ count }) => count === 0);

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
              <Field type="search" label={t('agentPage.memory.search')} value={words} onChange={({ target }) => setWords(target.value)} />
              <Found search={words} count={Object.values(shown.groups).reduce((all, { count }) => all + count, 0)} />
            </Stack>
            {add}
          </Stack>
          <Typography role="status" color="textSecondary" sx={{ '&:empty': { display: 'none' } }}>
            {actions.progress}
          </Typography>
          {noMatch && <Typography color="textSecondary">{t('agentPage.memory.noMatch')}</Typography>}
          <Copies merge={actions.merge} />
          {look.count > 0 ? (
            <Section title={counted(t('agentPage.memory.look'), look.count)} description={t('agentPage.memory.lookHelp')} anchor="look">
              <ChosenNotes
                {...listOf('look', look)}
                actions={[
                  { key: 'keep', label: t('agentPage.memory.keep'), run: actions.keep },
                  { key: 'forget', label: t('agentPage.memory.forget'), run: actions.forget },
                ]}
              >
                {row}
              </ChosenNotes>
            </Section>
          ) : null}
          {pinned.count > 0 ? (
            <Section title={counted(t('agentPage.memory.important'), pinned.count)} description={t('agentPage.memory.importantHelp')}>
              <LongList
                items={pinned.notes}
                total={pinned.count}
                onMore={(more) => show('important', more)}
                itemKey={({ note }) => note.id}
              >
                {({ note }) => row(note)}
              </LongList>
            </Section>
          ) : null}
          {remembered.count > 0 ? (
            <Section title={counted(t('agentPage.memory.remembered'), remembered.count)}>
              <ChosenNotes
                {...listOf('remembered', remembered)}
                actions={[{ key: 'forget', label: t('agentPage.memory.forget'), run: actions.forget }]}
              >
                {row}
              </ChosenNotes>
            </Section>
          ) : null}
          {forgotten.count > 0 ? (
            <Fold title={counted(t('agentPage.memory.forgotten'), forgotten.count)} key={query ? 'found' : 'all'} defaultOpen={Boolean(query)}>
              <Typography color="textSecondary">{t('agentPage.memory.forgottenHelp')}</Typography>
              <ChosenNotes
                {...listOf('forgotten', forgotten)}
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
        open={Boolean(adding ?? opened)}
        opened={opened}
        typed={adding ?? NOTHING_TYPED}
        onWriteOn={setAdding}
        onClose={() => {
          setAdding(undefined);
          if (opened) writeAddress('replaceState', hrefTo({ tab: 'memory' }));
        }}
      />
      <DecideSheet pair={pair} decide={actions.decide} onClose={() => setPair(null)} />
    </Stack>
  );
}
