'use client';

import { useCallback } from 'react';
import { chatService } from '@/frontend/services/chat';
import type { FileChanges } from '@/shared/types/earlierFiles';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { useChangesOf, useServerCopy, type ServerCopy } from '../useServerCopy';

export interface FilesOfChat extends FileChanges {
  made: RunResourceEntry[];
}

const made: ReadonlySet<string> = new Set(['capture', 'mcp-link', 'model-output', 'tool-result']);
const media: ReadonlySet<string> = new Set(['image', 'audio', 'blob']);

/** Files made for the person. Long answers of a tool are kept as files too, but nobody made them for anyone. */
const isMade = ({ producedBy: { source }, kind }: RunResourceEntry) =>
  made.has(source) && (source !== 'tool-result' || media.has(kind));

/** What the work changed and made. */
export function useFiles(chatId: string): ServerCopy<FilesOfChat> {
  const read = useCallback(async (): Promise<FilesOfChat> => {
    const [changes, resources] = await Promise.all([chatService.getChangedFiles(chatId), chatService.getRunResources(chatId)]);
    return { ...changes, made: resources.filter(isMade).sort((left, right) => right.createdAt - left.createdAt) };
  }, [chatId]);
  return useServerCopy(read, useChangesOf(chatId, 'files'));
}

export const fileName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
