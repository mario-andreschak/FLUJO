import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChangedFileInTalk } from '@/shared/types/earlierFiles';
import type { FilesBackEvent } from '@/shared/types/execution/events';

/** The files a step changed stand at the message that called its tool; what a helper changed stands at the newest message of the talk. */
export const carriesFilesOf = (toolCallId: string | undefined) => ({ depth, tool_calls: calls }: FlujoChatMessage): boolean =>
  toolCallId ? Boolean(calls?.some(({ id }) => id === toolCallId)) : !depth;

/** A call whose program went on says once more what it changed. */
export function withChangedFiles(message: FlujoChatMessage, files: readonly ChangedFileInTalk[]): FlujoChatMessage {
  const isSaidAgain = (known: ChangedFileInTalk) => known.call !== undefined && files.some(({ call, file }) => call === known.call && file === known.file);
  return { ...message, changedFiles: [...message.changedFiles?.filter(known => !isSaidAgain(known)) ?? [], ...files] };
}

/** The person took changes back, or took that back in turn. */
export function afterFilesBack(message: FlujoChatMessage, { files, calls, by }: Pick<FilesBackEvent, 'files' | 'calls' | 'by'>): FlujoChatMessage {
  let isOther = false;
  const changedFiles = message.changedFiles?.map((entry) => {
    const { file, call, back, ...rest } = entry;
    if (file === undefined || call === undefined || !files.includes(file)) return entry;
    const isBackAgain = back !== undefined && calls.includes(back);
    if (!isBackAgain && (back !== undefined || !calls.includes(call))) return entry;
    isOther = true;
    return { ...rest, file, call, ...(isBackAgain ? {} : { back: by }) };
  });
  return isOther ? { ...message, changedFiles } : message;
}
