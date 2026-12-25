import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { discardUpload, UploadDiskFullError, uploadInParts } from '@/frontend/utils/uploadInParts';
import { getSelectedWorkspace, onWorkspaceChanged, withWorkspaceUrl, workspaceStorageKey } from '@/frontend/utils/workspaceSelection';
import { isAtWork, isOfAgents, type BackupJob } from '@/shared/types/backup';

const LOOK_EVERY_MS = 1_000;
const TRY_AGAIN_AFTER_MS = 5_000;

/** A backup file on its way from this browser to FLUJO. It goes on while the person looks at another page. */
export interface SendingFile {
  file: File;
  selections: string[];
  /** The workspace agents come back into. */
  destination?: string;
  workspace: string;
  sent: number;
  problem?: 'disk-full' | 'failed';
  stop: () => void;
}

let sending: SendingFile | null = null;
/** Counts what was started or changed, so that every list on the page looks again. */
let changes = 0;
const listeners = new Set<() => void>();

function show(next: SendingFile | null): void {
  sending = next;
  listeners.forEach(listener => listener());
}

function lookAgain(): void {
  changes += 1;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The same file picked again, also after the page was closed, goes on where its upload stopped. */
function uploadIdOf(file: File): { id: string; forget: () => void } {
  const key = workspaceStorageKey('flujo.restore-upload');
  const name = JSON.stringify([file.name, file.size, file.lastModified]);
  const forget = () => { try { localStorage.removeItem(key); } catch { return; } };
  try {
    const [knownName, knownId] = JSON.parse(localStorage.getItem(key) ?? '[]') as string[];
    if (knownName === name && knownId) return { id: knownId, forget };
    const id = uuidv4();
    localStorage.setItem(key, JSON.stringify([name, id]));
    return { id, forget };
  } catch {
    return { id: uuidv4(), forget };
  }
}

/** FLUJO did not start the backup or restore. */
export class BackupNotStarted extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(`HTTP ${status}`);
    this.name = 'BackupNotStarted';
  }
}

async function start(workspace: string, body: object): Promise<BackupJob> {
  const response = await fetch(withWorkspaceUrl('/api/backups', workspace), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (response.status === 507) throw new UploadDiskFullError(0);
  if (!response.ok) throw new BackupNotStarted(response.status, (await response.json().catch(() => ({})) as { code?: string }).code);
  return (await response.json() as { backup: BackupJob }).backup;
}

export async function restoreFile(file: File, selections: string[], destination?: string): Promise<void> {
  if (sending && !sending.problem) return;
  const workspace = getSelectedWorkspace();
  const stopped = new AbortController();
  const { id, forget } = uploadIdOf(file);
  let current: SendingFile = { file, selections, destination, workspace, sent: 0, stop: () => { stopped.abort(); discardUpload(id); forget(); show(null); } };
  const change = (next: Partial<SendingFile>) => { if (!stopped.signal.aborted) show(current = { ...current, ...next }); };
  change({});
  try {
    await uploadInParts(file, `&workspace=${encodeURIComponent(workspace)}`, { id, signal: stopped.signal, onProgress: sent => change({ sent }) });
    await start(workspace, { selections, destination, from: { uploadId: id, fileName: file.name } });
    forget();
    show(null);
  } catch (error) {
    change({ problem: error instanceof UploadDiskFullError ? 'disk-full' : 'failed' });
  }
}

export function saveBackup({ id }: BackupJob): void {
  const link = document.createElement('a');
  link.href = withWorkspaceUrl(`/api/backups/${id}/file`);
  link.download = '';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

const LISTS = {
  backup: (job: BackupJob) => job.kind === 'backup' && !isOfAgents(job),
  restore: (job: BackupJob) => job.kind === 'restore' && !isOfAgents(job),
  agents: isOfAgents,
};

/** The backups, the restores, or both for the agents with memory, of this workspace. A backup made here is saved as a file as soon as it is ready. */
export function useBackups(list: keyof typeof LISTS) {
  const [backups, setBackups] = useState<BackupJob[]>([]);
  const asked = useSyncExternalStore(subscribe, () => changes, () => 0);
  const toSave = useRef(new Set<string>());
  const file = useSyncExternalStore(subscribe, () => sending, () => null);
  const isSending = file !== null;
  const workspace = useSyncExternalStore(onWorkspaceChanged, getSelectedWorkspace, getSelectedWorkspace);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      const response = await fetch('/api/backups').catch(() => undefined);
      const next = response?.ok ? (await response.json() as { backups: BackupJob[] }).backups : undefined;
      if (cancelled) return;
      if (next) {
        setBackups(next.filter(LISTS[list]));
        for (const backup of next.filter(({ id, state }) => state === 'finished' && toSave.current.delete(id))) saveBackup(backup);
      }
      if (next?.some(isAtWork)) timer = setTimeout(look, LOOK_EVERY_MS);
      else if (!response || response.status >= 500) timer = setTimeout(look, TRY_AGAIN_AFTER_MS);
    };
    void look();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [asked, isSending, list, workspace]);

  const create = useCallback(async (selections: string[]) => {
    toSave.current.add((await start(getSelectedWorkspace(), { selections })).id);
    lookAgain();
  }, []);
  const restoreKept = useCallback(async ({ id }: BackupJob, selections: string[], destination?: string) => {
    await start(getSelectedWorkspace(), { selections, destination, from: { backupId: id } });
    lookAgain();
  }, []);
  const ask = useCallback(async (method: 'POST' | 'DELETE', { id }: BackupJob, body?: { confirmed: true }) => {
    const sent = body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    await fetch(`/api/backups/${id}`, { method, ...sent }).catch(() => undefined);
    lookAgain();
  }, []);

  const isShown = file?.workspace === workspace && list === (isOfAgents(file) ? 'agents' : 'restore');
  return { workspace, backups, isSending: isSending && !file.problem, file: isShown ? file : null, create, restoreKept, ask };
}
