import { useEffect, useSyncExternalStore } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import { uploadIdOf } from '@/frontend/utils/uploadIdOf';
import { discardUpload, UploadDiskFullError, uploadInParts } from '@/frontend/utils/uploadInParts';
import { getSelectedWorkspace, onWorkspaceChanged, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { isAtWork, type BringingIn, type BringingInNow, type OtherChat } from '@/shared/types/broughtChats';

const ADDRESS = '/api/chat-imports';
const LOOK_EVERY_MS = 1_000;

/** A file with chats on its way from this browser to FLUJO. It goes on while the person looks at another page. */
export interface SendingChats {
  file: File;
  workspace: string;
  sent: number;
  problem?: 'disk-full' | 'failed';
  stop: () => void;
}

interface Shared {
  sending?: SendingChats;
  /** Counts what was started or ended here, so that every place that shows it looks again. */
  changes: number;
}

let shared: Shared = { changes: 0 };
const nothing: Shared = { changes: 0 };
const listeners = new Set<() => void>();

function change(next: Partial<Shared>): void {
  shared = { ...shared, ...next };
  listeners.forEach(listener => listener());
}
const lookAgain = () => change({ changes: shared.changes + 1 });

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** What this person brings in or brought in from other apps, the newest first. */
export function useBringingIn() {
  const { sending, changes } = useSyncExternalStore(subscribe, () => shared, () => nothing);
  const { value, readAgain } = useReading<BringingInNow>(ADDRESS);
  const imports = value?.imports ?? [];
  useEffect(() => { if (changes) void readAgain(); }, [changes, readAgain]);
  useEffect(() => onWorkspaceChanged(() => void readAgain()), [readAgain]);
  useInterval(() => void readAgain(), imports.some(isAtWork) ? LOOK_EVERY_MS : null);
  return {
    imports,
    isKnown: value !== undefined,
    mayBringBackBackups: value?.mayBringBackBackups === true,
    sending: sending?.workspace === getSelectedWorkspace() ? sending : undefined,
  };
}

export async function bringInChats(chats: readonly OtherChat[]): Promise<void> {
  await request(`${ADDRESS}/here`, 'POST', { chats: chats.map(({ id, title }) => ({ id, title })) });
  lookAgain();
}

export async function bringInFile(file: File): Promise<void> {
  if (shared.sending && !shared.sending.problem) return;
  const workspace = getSelectedWorkspace();
  const stopped = new AbortController();
  const { id, forget } = uploadIdOf(file, 'flujo.chats-upload');
  const stop = () => {
    stopped.abort();
    discardUpload(id);
    forget();
    change({ sending: undefined });
  };
  const show = (next: Partial<SendingChats>) => {
    if (!stopped.signal.aborted) change({ sending: { file, workspace, sent: 0, stop, ...next } });
  };
  show({});
  try {
    await uploadInParts(file, `&workspace=${encodeURIComponent(workspace)}`, { id, signal: stopped.signal, onProgress: sent => show({ sent }) });
    await request(withWorkspaceUrl(ADDRESS, workspace), 'POST', { uploadId: id, fileName: file.name });
    forget();
    change({ sending: undefined });
    lookAgain();
  } catch (error) {
    show({ problem: error instanceof UploadDiskFullError ? 'disk-full' : 'failed' });
  }
}

/** Stops it when it is at work, and forgets it otherwise. The chats that came stay. */
export async function endBringingIn({ id }: BringingIn): Promise<void> {
  await fetch(`${ADDRESS}/${id}`, { method: 'DELETE' }).catch(() => undefined);
  lookAgain();
}

/** The copies go to the trash. The other app keeps its chats. */
export async function takeBack(job: BringingIn): Promise<void> {
  await request('/v1/chat/conversations/delete', 'POST', { ids: job.came.flatMap(({ chat, isNew }) => isNew ? [chat] : []) });
  await endBringingIn(job);
}
