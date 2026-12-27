import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Typography } from '@mui/material';
import { v4 as uuidv4 } from 'uuid';
import type { UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { deletionsService } from '@/frontend/services/deletions';
import { trashService } from '@/frontend/services/trash';
import type { DeletableKind, Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { DeletedAnswer } from '@/shared/types/trash';
import { DeleteQuestion, needsQuestion } from './DeleteQuestion';
import { useDeletedNotices } from './useDeletedNotices';
import { reasonOf, reasonOfAll } from '@/frontend/utils/request';

type Named = Pick<ThingToDelete, 'id' | 'name'>;

interface Shown extends Pick<Deletion, 'id' | 'deleted' | 'done' | 'isDone' | 'undo'> {
  things: readonly Named[];
  isOnServer: boolean;
  still?: ReactNode;
}


interface Page<Item> {
  idOf: (item: Item) => string;
  nameOf: (item: Item) => string;
  /** What of them still works, with a way to stop it. */
  stillOf?: (items: readonly Item[]) => ReactNode;
  failedText: string;
  /** Undo brings back what is saved, so a change made a moment ago is saved first. */
  save?: () => Promise<unknown>;
  reload: () => void | Promise<unknown>;
  /** The person confirmed that these are to be deleted. */
  onDelete?: (items: readonly Item[]) => void;
  /** Undo brought these back. */
  onBack?: (ids: readonly string[]) => void;
}

/** Things of a list in which many can be chosen: the server deletes them all in one step, also when the page is closed. */
interface Many<Item> {
  kinds: readonly DeletableKind[];
  kindOf: (item: Item) => DeletableKind;
  /** For what gets its last name only once it is saved. */
  idNow?: (id: string) => Promise<string>;
  /** "12 agents" */
  countText: (count: number) => string;
  /** "12 agents deleted" */
  severalText: (count: number) => string;
}

/** A thing that has its own way to go. */
interface One {
  /** `error` says why it is still there. */
  deleteOne: (id: string) => Promise<{ deleted?: DeletedAnswer; error?: string }>;
}

/** Deletes at once, with Undo from the first moment for everything that one click deleted. More than a few are asked about. */
export function useDeletion<Item>(page: Page<Item> & (Many<Item> | One)) {
  const { idOf, nameOf, stillOf, failedText, save, reload, onDelete, onBack } = page;
  const many = 'kinds' in page ? page : undefined;
  const { t, formatNumber } = useI18n();
  const { saysDeleted, saysSeveralDeleted } = useDeletedNotices();
  const [shown, setShown] = useState<readonly Shown[]>([]);
  const [failed, setFailed] = useState<{ text: string; reason: string }>();
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [asked, setAsked] = useState<readonly Item[]>();
  const known = useRef(new Set<string>());
  const undone = useRef(new Set<string>());

  const stay = (ids: readonly string[]) => setLeaving(others => new Set([...others].filter(id => !ids.includes(id))));
  const leave = (ids: readonly string[]) => setLeaving(others => new Set([...others, ...ids]));
  const dismiss = (id: string) => setShown(items => items.filter(item => item.id !== id));
  const change = (id: string, next: Partial<Shown>) => setShown(items => items.map(item => item.id === id ? { ...item, ...next } : item));

  const end = async (itemIds: readonly string[], reasons: readonly string[]) => {
    await reload();
    stay(itemIds);
    if (reasons.length) setFailed({ text: failedText, reason: reasonOfAll(reasons) });
  };

  /** Deletes on the server, or goes on watching what a page before this one began. */
  const follow = async (id: string, itemIds: readonly string[], things: readonly ThingToDelete[]) => {
    const reasons: string[] = [];
    let last: Deletion | undefined;
    try {
      for await (const now of deletionsService.delete(id, things)) {
        if (undone.current.has(id)) return;
        last = now ?? last;
        if (now && !now.isDone) change(id, { deleted: now.deleted, done: now.done });
      }
      reasons.push(...last?.kept.map(({ reason }) => reasonOf(reason)) ?? []);
    } catch (error) {
      reasons.push(reasonOf(error));
    }
    if (undone.current.has(id)) return;
    await end(itemIds, reasons);
    if (last?.deleted.length && !last.undo) change(id, { deleted: last.deleted, isDone: true });
    else dismiss(id);
  };

  const start = (now: Omit<Shown, 'deleted' | 'done' | 'isDone' | 'isOnServer'>): Shown => {
    const started: Shown = { ...now, deleted: [], done: 0, isDone: false, isOnServer: true };
    known.current.add(now.id);
    leave(now.things.map(({ id }) => id));
    setShown(all => [...all, started]);
    return started;
  };

  const removeNow = async (items: readonly Item[]) => {
    setFailed(undefined);
    onDelete?.(items);
    const now = { id: uuidv4(), things: items.map(item => ({ id: idOf(item), name: nameOf(item) })), still: stillOf?.(items) };
    const itemIds = now.things.map(({ id }) => id);
    if ('deleteOne' in page) {
      leave(itemIds);
      await save?.();
      const answers = await Promise.all(itemIds.map(page.deleteOne));
      const deleted = answers.flatMap(answer => answer.deleted ?? []);
      await end(itemIds, answers.flatMap(({ error }) => error ?? []));
      if (deleted.length) setShown(all => [...all, { ...now, deleted, done: deleted.length, isDone: true, isOnServer: false }]);
      return;
    }
    const { kindOf, idNow = async (id: string) => id } = page;
    start(now);
    await save?.();
    const things = await Promise.all(items.map(async (item, index) => ({ ...now.things[index], id: await idNow(itemIds[index]), kind: kindOf(item) })));
    if (!undone.current.has(now.id)) await follow(now.id, itemIds, things);
  };

  const remove = async (items: readonly Item[]) => {
    if (many && needsQuestion(items.length)) setAsked(items);
    else await removeNow(items);
  };

  /** Its notice stays until all of them are back. When FLUJO says no, Undo can be chosen again. Answers whether all came back. */
  const undo = async ({ id, deleted, things, isOnServer }: Shown): Promise<boolean> => {
    const itemIds = things.map(thing => thing.id);
    undone.current.add(id);
    change(id, { undo: { done: 0, isDone: false, failed: [] } });
    stay(itemIds);
    const reasons: string[] = [];
    let isRefused = false;
    try {
      if (!isOnServer) for (const { trashId } of deleted.toReversed()) await trashService.restore(trashId);
      else for await (const now of deletionsService.undo(id)) {
        if (!now) continue;
        change(id, { deleted: now.deleted, undo: now.undo });
        if (now.undo?.isDone) reasons.push(...now.undo.failed.map(reasonOf));
      }
    } catch (error) {
      isRefused = true;
      reasons.push(reasonOf(error));
    }
    await reload();
    onBack?.(itemIds);
    if (isRefused) change(id, { undo: undefined, isDone: true });
    else dismiss(id);
    if (reasons.length) setFailed({ text: t('trash.restoreFailed'), reason: reasonOfAll(reasons) });
    return reasons.length === 0;
  };

  const goOn = useEffectEvent((running: readonly Deletion[]) => {
    for (const { id, things, undo: isUndone } of running) {
      if (known.current.has(id) || !things.some(({ kind }) => many?.kinds.includes(kind))) continue;
      const started = start({ id, things });
      if (isUndone) void undo(started);
      else void follow(id, things.map(thing => thing.id), things);
    }
  });
  const goesOnAlone = many !== undefined;
  useEffect(() => {
    if (goesOnAlone) void deletionsService.running().then(goOn, () => undefined);
  }, [goesOnAlone]);

  const toasts = shown.map((item): UndoToastItem => {
    const { id, things, deleted, done, isDone, undo: back, still } = item;
    const count = isDone || (back && deleted.length) ? deleted.length : things.length;
    const howFar = back ? count > 1 && t('trash.back', { done: formatNumber(back.done), count: formatNumber(count) })
      : !isDone && done > 0 && t('trash.underWay', { done: formatNumber(done), count: formatNumber(things.length) });
    const meant = back ? [] : deleted;
    const { message, more } = many && things.length > 1
      ? saysSeveralDeleted(many.severalText(count), meant, things.map(({ name }) => name)) : saysDeleted(things[0].name, meant[0]);
    return {
      id,
      isUnderWay: !isDone || back !== undefined,
      isComingBack: back !== undefined,
      message,
      more: (more || howFar || still) && (
        <>
          {more && <Typography>{more}</Typography>}
          {howFar && <Typography aria-live="off" color="textSecondary">{howFar}</Typography>}
          {still}
        </>
      ),
      onUndo: () => undo(item),
    };
  });
  const question = asked && many && (
    <DeleteQuestion
      things={many.countText(asked.length)}
      onKeep={() => setAsked(undefined)}
      onDelete={() => {
        setAsked(undefined);
        void removeNow(asked);
      }}
    />
  );
  return { leaving, remove, question, toasts, dismiss, failed, forgetFailure: () => setFailed(undefined) };
}
