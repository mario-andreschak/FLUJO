import omit from 'lodash/omit';
import type { ChatPageApi } from '@/frontend/chat/api';
import type { FileReference } from '@/shared/types/chatPage';
import { detailOf, isRefusal, type Asking } from './asking';
import type { Core } from './core';
import type { DeviceStorage } from './deviceStorage';
import type { ChatProblem, DraftFile, FileUpload } from './state';

/** Why a file did not get to the server. */
export class FileNotUploaded extends Error {
  constructor(readonly problem: ChatProblem) {
    super(problem.detail ?? problem.key);
  }
}

/** A browser keeps six lines to a server. The stream and what the person does meanwhile need some of them. */
const atOnce = 3;

function createTurns(count: number) {
  const waiting: Array<() => void> = [];
  let free = count;
  return async <Value>(work: () => Promise<Value>): Promise<Value> => {
    if (free) free -= 1;
    else await new Promise<void>(resolve => { waiting.push(resolve); });
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  device: DeviceStorage;
  onArrived: (fileId: string, reference: FileReference) => void;
}

/**
 * Brings files to the server under the id they have here, so doing it twice gives one file. The bytes stay on this
 * device until no box and no message on its way has the file, so an upload goes on after a reload.
 */
export function createUploads({ api, asking, core, device, onArrived }: Options) {
  const bytes = new Map<string, Blob>();
  const running = new Map<string, { end: AbortController; arriving: Promise<FileReference> }>();
  const inTurn = createTurns(atOnce);
  let shown: ReadonlyMap<string, FileUpload> = new Map();

  const show = (fileId: string, upload: FileUpload | undefined) => {
    const next = new Map(shown);
    if (upload) next.set(fileId, upload);
    else next.delete(fileId);
    shown = next;
    core.setLocal({ uploads: shown });
  };

  const read = async (fileId: string) => bytes.get(fileId) ?? device.readFile(fileId);

  /** A file that changed on the disk since it was added cannot be read any more. Its copy on this device can. */
  const forgetUnreadable = (fileId: string) =>
    bytes.get(fileId)?.slice(0, 1).arrayBuffer().catch(() => { bytes.delete(fileId); });

  const upload = async (file: DraftFile, signal: AbortSignal): Promise<FileReference> => {
    let share = 0;
    let request: Promise<FileReference> | undefined;
    const ask = async () => {
      signal.throwIfAborted();
      const blob = await read(file.id);
      if (!blob) throw new FileNotUploaded({ key: 'chat.file.lost' });
      request ??= api.uploadFile(file, blob, {
        signal,
        onProgress(done) {
          share = done;
          show(file.id, { share });
        },
      }).finally(() => { request = undefined; });
      return request;
    };
    try {
      return await asking.until(ask, {
        isFinal: error => signal.aborted || error instanceof FileNotUploaded || isRefusal(error),
        onTrouble(error) {
          if (error) void forgetUnreadable(file.id);
          show(file.id, {
            share,
            ...(error ? { problem: { key: 'chat.file.notYetUploaded', detail: detailOf(error) } } : {}),
          });
        },
      });
    } catch (error) {
      if (signal.aborted || error instanceof FileNotUploaded) throw error;
      throw new FileNotUploaded({ key: 'chat.file.refused', detail: detailOf(error) });
    }
  };

  const bring = (file: DraftFile): Promise<FileReference> => {
    if (file.reference) return Promise.resolve(file.reference);
    const before = running.get(file.id);
    if (before) return before.arriving;
    const end = new AbortController();
    const arriving = inTurn(() => upload(file, end.signal)).then(reference => {
      if (!end.signal.aborted) {
        running.delete(file.id);
        show(file.id, undefined);
        onArrived(file.id, reference);
      }
      return reference;
    }, error => {
      if (!end.signal.aborted) {
        running.delete(file.id);
        show(file.id, { share: 0, problem: (error as FileNotUploaded).problem, failed: true });
      }
      throw error;
    });
    arriving.catch(() => undefined);
    running.set(file.id, { end, arriving });
    show(file.id, { share: 0 });
    return arriving;
  };

  const bytesOf = async (files: readonly DraftFile[]): Promise<Map<DraftFile, Blob>> => {
    const found = await Promise.all(files.map(async file =>
      [file, await read(file.id).catch(() => undefined)] as const));
    return new Map(found.filter((item): item is [DraftFile, Blob] => item[1] !== undefined));
  };

  return {
    bytes: bytes as ReadonlyMap<string, Blob>,
    read,
    bring,
    take(file: DraftFile, blob: Blob) {
      bytes.set(file.id, blob);
      void bring(file).catch(() => undefined);
    },
    /** The server said no, maybe because it does not have a file any more: what is still here is brought again. */
    async anew(files: readonly DraftFile[]): Promise<DraftFile[]> {
      const held = await bytesOf(files);
      return files.map(file => held.has(file) ? omit(file, 'reference') : file);
    },
    /** The device is about to forget these files, but this window may still need them. */
    async hold(files: readonly DraftFile[]) {
      for (const [{ id }, blob] of await bytesOf(files)) bytes.set(id, blob);
    },
    /** Nobody needs these files any more. */
    drop(files: readonly DraftFile[]) {
      for (const { id } of files) {
        running.get(id)?.end.abort();
        running.delete(id);
        bytes.delete(id);
        if (shown.has(id)) show(id, undefined);
      }
    },
  };
}

export type Uploads = ReturnType<typeof createUploads>;
