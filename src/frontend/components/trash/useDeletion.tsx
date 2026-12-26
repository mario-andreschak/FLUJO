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

type Named = Pick<ThingToDelete, 'id' | 'name'>;

interface Shown extends Pick<Deletion, 'id' | 'deleted' | 'done' | 'isDone'> {
  things: readonly Named[];
  isOnServer: boolean;
  still?: ReactNode;
}

const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);

interface Page<Item> {
  idOf: (item: Item) => string;
  nameOf: (item: Item) => string;
  /** What of them still works, with a way to stop it. */
  stillOf?: (items: readonly Item[]) => ReactNode;
  failedText: string;
  /** Undo brings back what is saved, so a change made a moment ago is saved first. */
  save?: () => Promise<unknown>;
  reload: () => void | Promise<unknown>;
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
  const { idOf, nameOf, stillOf, failedText, save, reload, onBack } = page;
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

  const end = async (itemIds: readonly string[], reasons: readonly string[]) => {
    await reload();
    stay(itemIds);
    if (reasons.length) setFailed({ text: failedText, reason: [...new Set(reasons)].join('\n') });
  };

  /** Deletes on the server, or goes on watching what a page before this one began. */
  const follow = async (id: string, itemIds: readonly string[], things: readonly ThingToDelete[]) => {
    const reasons: string[] = [];
    let last: Partial<Deletion> = {};
    try {
      for await (last of deletionsService.follow(id, things)) {
        const { deleted = [], done = 0 } = last;
        if (!last.isDone) setShown(items => items.map(item => item.id === id ? { ...item, deleted, done } : item));
      }
      reasons.push(...last.kept?.map(({ reason }) => reason) ?? []);
    } catch (error) {
      reasons.push(reasonOf(error));
    }
    if (undone.current.has(id)) return;
    await end(itemIds, reasons);
    const { deleted = [] } = last;
    setShown(items => items.flatMap(item => item.id !== id ? [item] : deleted.length ? [{ ...item, deleted, isDone: true }] : []));
  };

  const start = (now: Omit<Shown, 'deleted' | 'done' | 'isDone' | 'isOnServer'>) => {
    known.current.add(now.id);
    leave(now.things.map(({ id }) => id));
    setShown(all => [...all, { ...now, deleted: [], done: 0, isDone: false, isOnServer: true }]);
  };

  const removeNow = async (items: readonly Item[]) => {
    setFailed(undefined);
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

  const undo = async ({ id, deleted, things, isOnServer }: Shown) => {
    const itemIds = things.map(thing => thing.id);
    undone.current.add(id);
    dismiss(id);
    stay(itemIds);
    const trashIds = deleted.map(({ trashId }) => trashId);
    try {
      const refused = isOnServer ? await deletionsService.undo(id, trashIds) : [];
      if (!isOnServer) for (const trashId of trashIds.toReversed()) await trashService.restore(trashId);
      if (refused.length) throw new Error([...new Set(refused)].join('\n'));
    } catch (error) {
      setFailed({ text: t('trash.restoreFailed'), reason: reasonOf(error) });
    }
    await reload();
    onBack?.(itemIds);
  };

  const goOn = useEffectEvent((running: readonly Deletion[]) => {
    for (const { id, things } of running) {
      if (known.current.has(id) || !things.some(({ kind }) => many?.kinds.includes(kind))) continue;
      start({ id, things });
      void follow(id, things.map(thing => thing.id), things);
    }
  });
  const goesOnAlone = many !== undefined;
  useEffect(() => {
    if (goesOnAlone) void deletionsService.running().then(goOn, () => undefined);
  }, [goesOnAlone]);

  const toasts = shown.map((item): UndoToastItem => {
    const { id, things, deleted, done, isDone, still } = item;
    const count = isDone ? deleted.length : things.length;
    return {
      id,
      isUnderWay: !isDone,
      message: (
        <>
          {things.length === 1 ? saysDeleted(things[0].name, deleted[0]) : many && saysSeveralDeleted(many.severalText(count), deleted)}
          {!isDone && done > 0 && (
            <Typography aria-live="off" color="textSecondary">{t('trash.underWay', { done: formatNumber(done), count: formatNumber(things.length) })}</Typography>
          )}
          {still}
        </>
      ),
      onUndo: () => void undo(item),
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
