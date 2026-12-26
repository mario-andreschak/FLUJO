"use client";

import React, { useCallback } from 'react';
import { Stack, Typography } from '@mui/material';
import { CutText, Fold, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { useAgentPage } from '../AgentContext';
import { usePart } from '../usePart';
import type { NoteActions } from './useNoteActions';

/** Notes that say one thing in several ways, to be made one of them. */
export default function Copies({ merge }: { merge: NoteActions['merge'] }) {
  const { t, formatNumber } = useI18n();
  const { id } = useAgentPage();
  const { value: groups = [] } = usePart({ part: 'copies' }, useCallback(() => personasService.noteCopies(id), [id]));
  if (groups.length === 0) return null;
  return (
    <Fold title={t('agentPage.counted', { title: t('agentPage.memory.copies'), count: formatNumber(groups.length) })}>
      <Typography color="textSecondary">{t('agentPage.memory.copiesHelp')}</Typography>
      {groups.length > 1 ? (
        <QuietButton changes sx={{ alignSelf: 'flex-start', ml: -1.5 }} onClick={() => void merge(groups)}>{t('agentPage.memory.mergeAll')}</QuietButton>
      ) : null}
      <LongList items={groups} itemKey={([note]) => note.id}>
        {(group) => (
          <Stack useFlexGap spacing={0.5} sx={{ alignItems: 'flex-start', borderTop: 1, borderColor: 'divider', py: 1.5 }}>
            {group.map((note, place) => (
              <CutText key={note.id} lines={4} sx={{ whiteSpace: 'pre-wrap', color: place > 0 ? 'text.secondary' : undefined }}>{note.content}</CutText>
            ))}
            <QuietButton changes size="small" sx={{ ml: -1 }} onClick={() => void merge([group])}>{t('agentPage.memory.merge')}</QuietButton>
          </Stack>
        )}
      </LongList>
    </Fold>
  );
}
