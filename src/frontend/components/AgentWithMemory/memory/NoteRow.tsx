"use client";

import React from 'react';
import { Box, Checkbox } from '@mui/material';
import { CutText, ItemRow, LongList, MoreMenu, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import { daysLeft, mayBeImportant, noteSource } from './notes';
import type { NoteActions } from './useNoteActions';

const FIRST_OTHERS = 2;

export function useNoteFacts() {
  const { t, tp, formatDate } = useI18n();
  return (note: MemoryItem, now: number): string => {
    const day = (time: number) => formatDate(time, { dateStyle: 'medium' });
    const left = daysLeft(note, now);
    return [
      t(noteSource(note)),
      left === undefined ? '' : left === 0 ? t('agentPage.memory.lastDay') : tp('agentPage.memory.daysLeft', left),
      note.status === 'forgotten' && note.lifecycleReason === 'expired' ? t('agentPage.memory.notConfirmed') : '',
      note.validFrom !== undefined ? t('agentPage.memory.countsFrom', { date: day(note.validFrom) }) : '',
      note.validUntil !== undefined ? t('agentPage.memory.countsUntil', { date: day(note.validUntil) }) : '',
    ].filter(Boolean).join(' · ');
  };
}

export default function NoteRow({ note, now, important, others, actions, chosen, onChoose, onDecide }: {
  note: MemoryItem;
  now: number;
  important: boolean;
  /** Notes that say the opposite. */
  others: MemoryItem[];
  actions: NoteActions;
  chosen?: boolean;
  onChoose?: (chosen: boolean) => void;
  onDecide: (other: MemoryItem) => void;
}) {
  const { t } = useI18n();
  const { hrefTo } = useAgentPage();
  const facts = useNoteFacts();
  const forgotten = note.status === 'forgotten';
  const short = note.content.slice(0, 60);
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', minWidth: 0 }}>
      {onChoose ? (
        <Checkbox
          checked={chosen}
          onChange={(event) => onChoose(event.target.checked)}
          slotProps={{ input: { 'aria-label': t('agentPage.memory.choose', { note: short }) } }}
        />
      ) : null}
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <ItemRow
          href={hrefTo({ tab: 'memory', section: note.id })}
          primary={<CutText lines={4} sx={{ whiteSpace: 'pre-wrap' }}>{note.content}</CutText>}
          secondary={facts(note, now)}
          trailing={(
            <>
              {note.status === 'candidate' ? (
                <QuietButton changes size="small" onClick={() => void actions.keep([note])}>{t('agentPage.memory.keep')}</QuietButton>
              ) : null}
              {forgotten ? (
                <QuietButton changes size="small" onClick={() => void actions.bringBack([note])}>{t('ui.bringBack')}</QuietButton>
              ) : (
                <MoreMenu
                  label={t('agentPage.more', { name: short })}
                  items={[
                    ...(mayBeImportant(note) ? [{
                      key: 'important',
                      label: t(important ? 'agentPage.memory.notImportant' : 'agentPage.memory.makeImportant'),
                      onSelect: () => void actions.setImportant(note, !important),
                    }] : []),
                    { key: 'forget', label: t('agentPage.memory.forget'), onSelect: () => void actions.forget([note]) },
                  ]}
                />
              )}
            </>
          )}
        />
        {others.length > 0 ? (
          <LongList items={others} itemKey={(other) => other.id} first={FIRST_OTHERS}>
            {(other) => (
              <ItemRow
                primary={<CutText lines={4} sx={{ whiteSpace: 'pre-wrap' }}>{t('agentPage.memory.contradicts', { note: other.content })}</CutText>}
                trailing={<QuietButton changes size="small" onClick={() => onDecide(other)}>{t('agentPage.memory.decide')}</QuietButton>}
              />
            )}
          </LongList>
        ) : null}
      </Box>
    </Box>
  );
}
