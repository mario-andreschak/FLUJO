"use client";

import { useMemo, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';

export interface NoteProgress {
  done: number;
  total: number;
}

/** What a person does with notes, one or many. Notes that could not be changed stay chosen. */
export function useNoteActions() {
  const { t, tp } = useI18n();
  const { id: agentId, detail, act, offerUndo } = useAgentPage();
  const [progress, setProgress] = useState<NoteProgress | null>(null);
  const importantIds = detail.persona.coreMemoryItemIds;

  const actions = useMemo(() => {
    const important = new Set(importantIds);
    const forEach = async (notes: readonly MemoryItem[], change: (note: MemoryItem) => Promise<unknown>) => {
      const changed: MemoryItem[] = [];
      let failure: unknown;
      await act(async () => {
        for (const note of notes) {
          if (notes.length > 1) setProgress({ done: changed.length, total: notes.length });
          await change(note).then(() => changed.push(note), (cause) => { failure = cause; });
        }
        setProgress(null);
        if (failure) throw failure;
      });
      return changed;
    };
    const undoForget = async (note: MemoryItem) => {
      await personasService.restoreMemory(agentId, note.id, note.status === 'candidate');
      if (important.has(note.id)) await personasService.pinMemory(agentId, note.id, true);
    };
    return {
      keep: (notes: readonly MemoryItem[]) => forEach(notes, ({ id }) => personasService.activateMemory(agentId, id)),
      bringBack: (notes: readonly MemoryItem[]) => forEach(notes, ({ id }) => personasService.restoreMemory(agentId, id)),
      forget: async (notes: readonly MemoryItem[]) => {
        const forgotten = await forEach(notes, ({ id }) => personasService.forgetMemory(agentId, id));
        if (forgotten.length > 0) {
          offerUndo({ message: tp('agentPage.memory.forgottenNote', forgotten.length), run: () => forEach(forgotten, undoForget) });
        }
        return forgotten;
      },
      setImportant: (note: MemoryItem, on: boolean) => act(() => personasService.pinMemory(agentId, note.id, on)),
      decide: (note: MemoryItem, other: MemoryItem, keep: 'this' | 'other' | 'both', reason: string) => {
        const dropped = keep === 'this' ? other : keep === 'other' ? note : undefined;
        return act(() => personasService.resolveMemoryConflict(agentId, note.id, {
          counterpartId: other.id,
          action: keep === 'both' ? 'keep_both' : keep === 'this' ? 'keep_left' : 'keep_right',
          reason,
        }), dropped ? {
          message: tp('agentPage.memory.forgottenNote', 1),
          run: () => personasService.restoreMemory(agentId, dropped.id, dropped.status === 'candidate'),
        } : undefined);
      },
    };
  }, [act, agentId, importantIds, offerUndo, tp]);

  return { ...actions, progress: progress ? t('agentPage.memory.progress', { done: progress.done, total: progress.total }) : null };
}

export type NoteActions = ReturnType<typeof useNoteActions>;
