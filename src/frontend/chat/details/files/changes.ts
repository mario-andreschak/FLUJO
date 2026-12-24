'use client';

import { useCallback, useState } from 'react';
import { chatService } from '@/frontend/services/chat';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { useChangesOf, useServerCopy, type ServerCopy } from '../useServerCopy';
import { readPatch, type FilePatch } from './patch';

export interface Change extends FilePatch {
  /** The step of the work that made it. */
  step: { id: string; name?: string; at: number };
}

export interface ChangedFile {
  path: string;
  kind: FilePatch['kind'];
  added: number;
  removed: number;
  /** Newest first. */
  changes: Change[];
}

export interface FilesOfChat {
  changed: ChangedFile[];
  made: RunResourceEntry[];
  /** Steps whose differences the server does not keep any more. */
  gone: number;
  /** Steps that are older than the ones read. */
  earlier: number;
  /** How many steps were asked for. */
  steps: number;
}

const made: ReadonlySet<string> = new Set(['capture', 'mcp-link', 'model-output', 'tool-result']);
const media: ReadonlySet<string> = new Set(['image', 'audio', 'blob']);

/** Files made for the person. Long answers of a tool are kept as files too, but nobody made them for anyone. */
const isMade = ({ producedBy: { source }, kind }: RunResourceEntry) =>
  made.has(source) && (source !== 'tool-result' || media.has(kind));

export function byFile(changes: readonly Change[]): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  for (const change of changes) {
    const file = files.get(change.path);
    if (!file) {
      const { path, kind, added, removed } = change;
      files.set(path, { path, kind, added, removed, changes: [change] });
      continue;
    }
    file.added += change.added;
    file.removed += change.removed;
    file.changes.push(change);
    if (change.kind === 'new' && file.kind !== 'deleted') file.kind = 'new';
  }
  return [...files.values()];
}

async function changesOf(chatId: string, { id, createdAt, producedBy }: RunResourceEntry): Promise<Change[] | undefined> {
  const patch = await chatService.getRunResourceText(chatId, id);
  const step = { id, name: producedBy.nodeName, at: createdAt };
  return patch === undefined ? undefined : readPatch(patch).map(file => ({ ...file, step }));
}

export const STEPS_AT_ONCE = 30;

/** What the work changed and made, from the differences the server keeps of every step. */
export function useFiles(chatId: string, steps: number): ServerCopy<FilesOfChat> {
  /** What a step changed never becomes something else, so its differences are read once. */
  const [known] = useState(() => new Map<string, Change[] | undefined>());
  const read = useCallback(async (): Promise<FilesOfChat> => {
    const resources = await chatService.getRunResources(chatId);
    const newestFirst = resources.toSorted((left, right) => right.createdAt - left.createdAt);
    const patches = newestFirst.filter(({ producedBy }) => producedBy.source === 'snapshot');
    const changes = await Promise.all(patches.slice(0, steps).map(async patch => {
      if (!known.has(patch.id)) known.set(patch.id, await changesOf(chatId, patch));
      return known.get(patch.id);
    }));
    return {
      changed: byFile(changes.flatMap(change => change ?? [])),
      made: newestFirst.filter(isMade),
      gone: changes.filter(change => change === undefined).length,
      earlier: Math.max(0, patches.length - steps),
      steps,
    };
  }, [chatId, steps, known]);
  return useServerCopy(read, useChangesOf(chatId, 'files'));
}
