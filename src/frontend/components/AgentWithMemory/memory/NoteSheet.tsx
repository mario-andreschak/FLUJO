"use client";

import React, { useEffect, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Box, Stack, Typography } from '@mui/material';
import { Field, Fold, LongList, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { personasService } from '@/frontend/services/personas';
import { dayInputValue } from '@/frontend/utils/dayInput';
import { chatsOfNote } from '@/shared/utils/chatsOfNote';
import type { MemoryItem, PersonaNotes } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import RecordLinks from '../RecordLinks';
import { dayTime, noteSource } from './notes';

/** What somebody typed for a new note. */
export interface TypedNote {
  content: string;
  from: string;
  until: string;
}

export const NOTHING_TYPED: TypedNote = { content: '', from: '', until: '' };

interface NoteFormProps {
  note?: MemoryItem;
  typed: TypedNote;
  onClose: () => void;
  /** The person wants the new note back that they did not add. */
  onWriteOn: (typed: TypedNote) => void;
}

/** However it is left, nothing that was typed is lost. */
function NoteForm({ note, typed, onClose, onWriteOn }: NoteFormProps) {
  const { t } = useI18n();
  const { id, act, change, offerUndo } = useAgentPage();
  const [content, setContent] = useState(note?.content ?? typed.content);
  const [from, setFrom] = useState(note ? dayInputValue(note.validFrom) : typed.from);
  const [until, setUntil] = useState(note ? dayInputValue(note.validUntil) : typed.until);
  const [requestId] = useState(() => `memory_${uuidv4().replaceAll('-', '')}`);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const validFrom = dayTime(from, 'start', note?.validFrom);
  const validUntil = dayTime(until, 'end', note?.validUntil);
  const backwards = validFrom !== undefined && validUntil !== undefined && validUntil < validFrom;
  const changed = content.trim() !== (note?.content ?? '').trim() || validFrom !== note?.validFrom || validUntil !== note?.validUntil;
  const readOnly = note?.status === 'forgotten' || note?.status === 'superseded';

  const correct = (before: MemoryItem) => {
    if (readOnly || !content.trim() || !changed) return;
    const dates = backwards ? before : { validFrom, validUntil };
    void act(() => personasService.correctMemory(id, before, content.trim(), { validFrom: dates.validFrom, validUntil: dates.validUntil }), {
      message: t('agentPage.memory.changedNote'), run: () => personasService.restoreMemory(id, before.id),
    });
  };
  const putAside = () => {
    if (content.trim() && !saving) offerUndo({ message: t('agentPage.memory.notAdded'), run: async () => onWriteOn({ content, from, until }) });
  };
  const leave = useLatest(() => (note ? correct(note) : putAside()));
  useEffect(() => () => leave.current(), [leave]);

  const add = async () => {
    setSaving(true);
    setFailed(false);
    try {
      await change<unknown>(() => personasService.createMemory(id, {
        content: content.trim(),
        requestId,
        ...(validFrom === undefined ? {} : { validFrom }),
        ...(validUntil === undefined ? {} : { validUntil }),
      }));
      onClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  if (readOnly) return <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{note.content}</Typography>;
  return (
    <Stack
      component="form"
      spacing={2.5}
      onSubmit={(event: React.FormEvent) => {
        event.preventDefault();
        if (content.trim() && !backwards && !saving) void add();
      }}
    >
      <Field
        autoFocus={!note}
        required
        multiline
        minRows={4}
        label={t('agentPage.memory.what')}
        help={t(note ? 'agentPage.memory.correctHelp' : 'agentPage.memory.addHelp')}
        value={content}
        onChange={({ target }) => setContent(target.value)}
      />
      <Fold title={t('agentPage.memory.onlyForATime')} defaultOpen={Boolean(note?.validFrom ?? note?.validUntil)}>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: 2 }}>
          <Field type="date" label={t('agentPage.memory.from')} value={from} onChange={({ target }) => setFrom(target.value)} />
          <Field
            type="date"
            label={t('agentPage.memory.until')}
            value={until}
            error={backwards ? t('agentPage.memory.backwards') : undefined}
            onChange={({ target }) => setUntil(target.value)}
          />
        </Box>
      </Fold>
      {failed ? <Typography role="alert" color="error">{t('agentPage.failedKept')}</Typography> : null}
      {note ? null : (
        <MainButton type="submit" loading={saving} disabled={!content.trim() || backwards} sx={{ alignSelf: 'flex-start' }}>
          {t(failed ? 'ui.tryAgain' : 'agentPage.memory.add')}
        </MainButton>
      )}
    </Stack>
  );
}

function WhereFrom({ note, earlier }: NonNullable<PersonaNotes['opened']>) {
  const { t, formatDate } = useI18n();
  const { id, act, offerUndo } = useAgentPage();
  const bringBack = (version: MemoryItem) => act(async () => {
    const back = await personasService.restoreMemory(id, version.id);
    if (back.id !== version.id) {
      offerUndo({ message: t('agentPage.memory.earlierBackNote'), run: () => personasService.restoreMemory(id, note.id) });
    }
  });
  const [chat] = chatsOfNote(note);
  const at = (time: number) => formatDate(time, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Stack useFlexGap spacing={1}>
      <Typography component="h3" variant="h3">{t('agentPage.memory.whereFrom')}</Typography>
      <Typography>{t(noteSource(note))}</Typography>
      {chat ? <Box sx={{ ml: -1.25 }}><RecordLinks links={[{ kind: 'conversation', id: chat }]} /></Box> : null}
      <Typography variant="body2" color="textSecondary">{t('agentPage.memory.changedAt', { date: at(note.updatedAt) })}</Typography>
      {earlier.length > 0 ? (
        <Fold title={t('agentPage.memory.earlier', { count: earlier.length })}>
          <LongList items={earlier} itemKey={(version) => version.id}>
            {(version) => (
              <Stack sx={{ py: 1, alignItems: 'flex-start' }}>
                <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{version.content}</Typography>
                <Typography variant="body2" color="textSecondary">{at(version.updatedAt)}</Typography>
                {version.status === 'superseded' || version.status === 'forgotten' ? (
                  <QuietButton changes size="small" sx={{ ml: -1.25 }} onClick={() => void bringBack(version)}>
                    {t('ui.bringBack')}
                  </QuietButton>
                ) : null}
              </Stack>
            )}
          </LongList>
        </Fold>
      ) : null}
    </Stack>
  );
}

/** Writes a new note, or shows one: correct it, see where it comes from, and what it said before. */
export default function NoteSheet({ open, opened, typed, onClose, onWriteOn }: {
  open: boolean;
  opened?: PersonaNotes['opened'];
} & Pick<NoteFormProps, 'typed' | 'onClose' | 'onWriteOn'>) {
  const { t } = useI18n();
  const note = opened?.note;
  return (
    <Sheet open={open} title={t(note ? 'agentPage.memory.note' : 'agentPage.memory.add')} onClose={onClose}>
      <Stack useFlexGap spacing={3} key={note?.id ?? 'new'}>
        <NoteForm note={note} typed={typed} onClose={onClose} onWriteOn={onWriteOn} />
        {opened ? <WhereFrom {...opened} /> : null}
      </Stack>
    </Sheet>
  );
}
