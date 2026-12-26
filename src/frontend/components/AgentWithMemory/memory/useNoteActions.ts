"use client";

import { useMemo, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { useAgentPage, type UndoOffer } from '../AgentContext';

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
    /** A second try goes on with the notes that are left. */
    const forEach = async (
      notes: readonly MemoryItem[],
      change: (note: MemoryItem) => Promise<unknown>,
      undoFor?: (changed: readonly MemoryItem[]) => UndoOffer,
    ) => {
      const changed: MemoryItem[] = [];
      await act(async () => {
        const before = changed.length;
        let failure: unknown;
        for (const note of notes.filter((one) => !changed.includes(one))) {
          if (notes.length > 1) setProgress({ done: changed.length, total: notes.length });
          await change(note).then(() => changed.push(note), (cause) => { failure = cause; });
        }
        setProgress(null);
        if (undoFor && changed.length > before) offerUndo(undoFor(changed.slice(before)));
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
      forget: (notes: readonly MemoryItem[]) => forEach(
        notes,
        ({ id }) => personasService.forgetMemory(agentId, id),
        (forgotten) => ({
          message: tp('agentPage.memory.forgottenNote', forgotten.length),
          run: () => forEach(forgotten, undoForget),
        }),
      ),
      /** The first note says all that the others say, and the person kept it by choosing this. */
      merge: async (groups: readonly (readonly MemoryItem[])[]) => {
        const kept = groups.map(([note]) => note);
        const extra = groups.flatMap(([, ...others]) => others);
        const toPin = groups.filter(([note, ...others]) => !important.has(note.id) && others.some(({ id }) => important.has(id)))
          .map(([note]) => note);
        const suggested = kept.filter(({ status }) => status === 'candidate');
        if ((await forEach(suggested, ({ id }) => personasService.activateMemory(agentId, id))).length < suggested.length) return;
        if ((await forEach(toPin, ({ id }) => personasService.pinMemory(agentId, id, true))).length < toPin.length) return;
        await forEach(
          extra,
          ({ id }) => personasService.forgetMemory(agentId, id),
          (merged) => ({ message: tp('agentPage.memory.mergedNote', merged.length), run: () => forEach(merged, undoForget) }),
        );
      },
      setImportant: (note: MemoryItem, on: boolean) => act(() => personasService.pinMemory(agentId, note.id, on)),
      decide: (note: MemoryItem, other: MemoryItem, keep: 'this' | 'other' | 'both', reason: string) => {
        const resolutionId = `resolution_${uuidv4().replaceAll('-', '')}`;
        return act(() => personasService.resolveMemoryConflict(agentId, note.id, {
          counterpartId: other.id,
          action: keep === 'both' ? 'keep_both' : keep === 'this' ? 'keep_left' : 'keep_right',
          reason,
          resolutionId,
        }), {
          message: t('agentPage.memory.decidedNote'),
          run: () => personasService.reopenMemoryConflict(agentId, note.id, resolutionId),
        });
      },
    };
  }, [act, agentId, importantIds, offerUndo, t, tp]);

  return { ...actions, progress: progress ? t('agentPage.memory.progress', { done: progress.done, total: progress.total }) : null };
}

export type NoteActions = ReturnType<typeof useNoteActions>;
