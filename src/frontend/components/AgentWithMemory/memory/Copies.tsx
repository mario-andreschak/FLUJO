"use client";

import React, { useEffect, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { CutText, Fold, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import type { NoteActions } from './useNoteActions';

/** Notes that say one thing in several ways, to be made one of them. */
export default function Copies({ notes, merge }: { notes: ReadonlyMap<string, MemoryItem>; merge: NoteActions['merge'] }) {
  const { t, formatNumber } = useI18n();
  const { id } = useAgentPage();
  const [found, setFound] = useState<string[][]>([]);
  useEffect(() => {
    let isCurrent = true;
    personasService.noteCopies(id).then((groups) => { if (isCurrent) setFound(groups); }, () => undefined);
    return () => { isCurrent = false; };
  }, [id, notes]);

  const groups = found
    .map((ids) => ids.flatMap((note) => notes.get(note) ?? []).filter(({ status }) => status === 'active' || status === 'candidate'))
    .filter((group, place) => group.length > 1 && group[0].id === found[place][0]);
  if (groups.length === 0) return null;
  return (
    <Fold title={t('agentPage.counted', { title: t('agentPage.memory.copies'), count: formatNumber(groups.length) })}>
      <Typography color="textSecondary">{t('agentPage.memory.copiesHelp')}</Typography>
      {groups.length > 1 ? (
        <QuietButton sx={{ alignSelf: 'flex-start', ml: -1.5 }} onClick={() => void merge(groups)}>{t('agentPage.memory.mergeAll')}</QuietButton>
      ) : null}
      <LongList items={groups} itemKey={([note]) => note.id}>
        {(group) => (
          <Stack useFlexGap spacing={0.5} sx={{ alignItems: 'flex-start', borderTop: 1, borderColor: 'divider', py: 1.5 }}>
            {group.map((note, place) => (
              <CutText key={note.id} lines={4} sx={{ whiteSpace: 'pre-wrap', color: place > 0 ? 'text.secondary' : undefined }}>{note.content}</CutText>
            ))}
            <QuietButton size="small" sx={{ ml: -1 }} onClick={() => void merge([group])}>{t('agentPage.memory.merge')}</QuietButton>
          </Stack>
        )}
      </LongList>
    </Fold>
  );
}
