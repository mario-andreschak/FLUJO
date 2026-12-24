"use client";

import React, { useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Box, Stack, Typography } from '@mui/material';
import { Field, Fold, LongList, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PersonasApiError, personasService } from '@/frontend/services/personas';
import { dayInputValue } from '@/frontend/utils/dayInput';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import { dayTime, earlierTexts, newestVersion, noteSource } from './notes';

function NoteForm({ note, onClose }: { note?: MemoryItem; onClose: () => void }) {
  const { t } = useI18n();
  const { id, change } = useAgentPage();
  const [content, setContent] = useState(note?.content ?? '');
  const [from, setFrom] = useState(dayInputValue(note?.validFrom));
  const [until, setUntil] = useState(dayInputValue(note?.validUntil));
  const [requestId] = useState(() => `memory_${uuidv4().replaceAll('-', '')}`);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const validFrom = dayTime(from, 'start', note?.validFrom);
  const validUntil = dayTime(until, 'end', note?.validUntil);
  const backwards = validFrom !== undefined && validUntil !== undefined && validUntil < validFrom;
  const changed = content.trim() !== (note?.content ?? '').trim() || validFrom !== note?.validFrom || validUntil !== note?.validUntil;
  const readOnly = note?.status === 'forgotten' || note?.status === 'superseded';

  const correctNewest = async (known: MemoryItem) => {
    const correct = (version: MemoryItem) => personasService.correctMemory(id, version, content.trim(), { validFrom, validUntil });
    try {
      return await correct(known);
    } catch (cause) {
      if (!(cause instanceof PersonasApiError) || cause.code !== 'memory_changed') throw cause;
      const { memoryItems } = await personasService.get(id);
      return correct(newestVersion(known.id, memoryItems) ?? known);
    }
  };
  const save = async () => {
    setSaving(true);
    setFailed(false);
    try {
      await change<unknown>(() => (note ? correctNewest(note) : personasService.createMemory(id, {
        content: content.trim(),
        requestId,
        ...(validFrom === undefined ? {} : { validFrom }),
        ...(validUntil === undefined ? {} : { validUntil }),
      })));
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
        if (content.trim() && changed && !backwards && !saving) void save();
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
      <MainButton type="submit" loading={saving} disabled={!content.trim() || !changed || backwards} sx={{ alignSelf: 'flex-start' }}>
        {t(failed ? 'ui.tryAgain' : note ? 'agentPage.memory.save' : 'agentPage.memory.add')}
      </MainButton>
    </Stack>
  );
}

function WhereFrom({ note }: { note: MemoryItem }) {
  const { t, formatDate } = useI18n();
  const { id, detail, act, offerUndo } = useAgentPage();
  const bringBack = (version: MemoryItem) => act(async () => {
    const back = await personasService.restoreMemory(id, version.id);
    if (back.id !== version.id) {
      offerUndo({ message: t('agentPage.memory.earlierBackNote'), run: () => personasService.restoreMemory(id, note.id) });
    }
  });
  const earlier = earlierTexts(note, new Map(detail.memoryItems.map((item) => [item.id, item])));
  const at = (time: number) => formatDate(time, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Stack useFlexGap spacing={1}>
      <Typography component="h3" variant="h3">{t('agentPage.memory.whereFrom')}</Typography>
      <Typography>{t(noteSource(note))}</Typography>
      <Typography variant="body2" color="textSecondary">{t('agentPage.memory.changedAt', { date: at(note.updatedAt) })}</Typography>
      {earlier.length > 0 ? (
        <Fold title={t('agentPage.memory.earlier', { count: earlier.length })}>
          <LongList items={earlier} itemKey={(version) => version.id}>
            {(version) => (
              <Stack sx={{ py: 1, alignItems: 'flex-start' }}>
                <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{version.content}</Typography>
                <Typography variant="body2" color="textSecondary">{at(version.updatedAt)}</Typography>
                {version.status === 'superseded' || version.status === 'forgotten' ? (
                  <QuietButton size="small" sx={{ ml: -1.25 }} onClick={() => void bringBack(version)}>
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
export default function NoteSheet({ open, note, onClose }: { open: boolean; note?: MemoryItem; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet open={open} title={t(note ? 'agentPage.memory.note' : 'agentPage.memory.add')} onClose={onClose}>
      <Stack useFlexGap spacing={3} key={note?.id ?? 'new'}>
        <NoteForm note={note} onClose={onClose} />
        {note ? <WhereFrom note={note} /> : null}
      </Stack>
    </Sheet>
  );
}
