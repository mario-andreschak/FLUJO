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

/** Whether everything came back that does so without being named. */
export const isAllBack = (files: readonly Pick<ChangedFileInTalk, 'back' | 'leftBy'>[]): boolean =>
  files.some(({ back }) => back !== undefined) && files.every(({ back, leftBy }) => (back ?? leftBy) !== undefined);

/** The person took changes back, or took that back in turn. */
export function afterFilesBack(message: FlujoChatMessage, { files, calls, by, left }: Pick<FilesBackEvent, 'files' | 'calls' | 'by' | 'left'>): FlujoChatMessage {
  const all = new Set(files), stay = new Set(left?.files);
  /** `undefined` stands for a change that is in force. */
  const backAfter = (call: number, back?: number) => (back === undefined ? calls.includes(call) ? by : back : calls.includes(back) ? undefined : back);
  const leftAfter = (file: string, call: number, leftBy?: number) =>
    stay.has(file) && left?.calls.includes(call) ? by : leftBy !== undefined && calls.includes(leftBy) ? undefined : leftBy;
  const after = (entries: readonly ChangedFileInTalk[] | undefined): ChangedFileInTalk[] | undefined => {
    const named = new Set(entries?.map(({ file }) => file));
    const countUnnamed = (of: Set<string>) => [...of].filter(file => !named.has(file)).length;
    const unnamed = countUnnamed(all), unnamedLeft = countUnnamed(stay);
    const othersAfter = (others: ChangedFileInTalk['others'], call: number): ChangedFileInTalk['others'] => {
      const { count = 0, back, left: stayed = 0 } = others ?? {};
      if (stayed > 0 && back === by) return { count, back, left: Math.max(0, stayed - unnamed) };
      const next = unnamed + unnamedLeft >= count - stayed ? backAfter(call, back) : back;
      if (!others || next === back) return others;
      return { count, ...(next === undefined ? {} : { back: next, ...(unnamedLeft > 0 ? { left: unnamedLeft } : {}) }) };
    };
    return entries?.map((entry) => {
      const { file, call, back, leftBy, others, ...rest } = entry;
      if (file === undefined || call === undefined) return entry;
      const next = all.has(file) ? backAfter(call, back) : back;
      const nextLeftBy = next === undefined ? leftAfter(file, call, leftBy) : undefined;
      const nextOthers = othersAfter(others, call);
      if (next === back && nextLeftBy === leftBy && nextOthers === others) return entry;
      return {
        ...rest, file, call, ...(next === undefined ? {} : { back: next }), ...(nextLeftBy === undefined ? {} : { leftBy: nextLeftBy }),
        ...(nextOthers ? { others: nextOthers } : {}),
      };
    });
  };
  const changedFiles = after(message.changedFiles);
  const answerAgainFiles = after(message.answerAgainFiles);
  if (!changedFiles?.some((entry, at) => entry !== message.changedFiles![at])
    && !answerAgainFiles?.some((entry, at) => entry !== message.answerAgainFiles![at])) return message;
  return { ...message, changedFiles, answerAgainFiles };
}
