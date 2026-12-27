import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChangedFileInTalk } from '@/shared/types/earlierFiles';
import type { FilesBackEvent } from '@/shared/types/execution/events';

/** The files a step changed stand at the message that called its tool; what a helper changed stands at the newest message of the talk. */
export const carriesFilesOf = (toolCallId: string | undefined) => ({ depth, tool_calls: calls }: FlujoChatMessage): boolean =>
  toolCallId ? Boolean(calls?.some(({ id }) => id === toolCallId)) : !depth;

/** A call whose program went on says once more what it changed. */
export function withChangedFiles(message: FlujoChatMessage, files: readonly ChangedFileInTalk[]): FlujoChatMessage {
  const isSaidAgain = ({ call }: ChangedFileInTalk) => call !== undefined && call === files[0]?.call;
  return { ...message, changedFiles: [...message.changedFiles?.filter(known => !isSaidAgain(known)) ?? [], ...files] };
}

const without = ({ answerAgainFiles: _offered, ...message }: FlujoChatMessage): FlujoChatMessage => message as FlujoChatMessage;

/** In another chat the line says what was done. What takes it back is kept with the chat it was done in. */
export function withoutWayBack(message: FlujoChatMessage): FlujoChatMessage {
  if (!message.changedFiles) return without(message);
  return { ...without(message), changedFiles: message.changedFiles.map(({ file: _file, call: _call, ...told }) => told) };
}

/** The person took changes back, or took that back in turn. */
export function afterFilesBack(message: FlujoChatMessage, { files, calls, by }: Pick<FilesBackEvent, 'files' | 'calls' | 'by'>): FlujoChatMessage {
  const all = new Set(files);
  /** `undefined` stands for a change that is in force. */
  const backAfter = (call: number, back?: number) => (back === undefined ? calls.includes(call) ? by : back : calls.includes(back) ? undefined : back);
  const after = (entries: readonly ChangedFileInTalk[] | undefined): ChangedFileInTalk[] | undefined => {
    const named = new Set(entries?.map(({ file }) => file));
    const unnamed = files.filter(file => !named.has(file)).length;
    return entries?.map((entry) => {
      const { file, call, back, others, ...rest } = entry;
      if (file === undefined || call === undefined) return entry;
      const next = all.has(file) ? backAfter(call, back) : back;
      const othersAfter = others && unnamed >= others.count ? backAfter(call, others.back) : others?.back;
      if (next === back && othersAfter === others?.back) return entry;
      return {
        ...rest, file, call, ...(next === undefined ? {} : { back: next }),
        ...(others ? { others: { count: others.count, ...(othersAfter === undefined ? {} : { back: othersAfter }) } } : {}),
      };
    });
  };
  const changedFiles = after(message.changedFiles);
  const answerAgainFiles = after(message.answerAgainFiles);
  if (!changedFiles?.some((entry, at) => entry !== message.changedFiles![at])
    && !answerAgainFiles?.some((entry, at) => entry !== message.answerAgainFiles![at])) return message;
  return { ...message, changedFiles, answerAgainFiles };
}
