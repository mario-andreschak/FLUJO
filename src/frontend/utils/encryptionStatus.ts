import { withWorkspaceUrl } from './workspaceSelection';

export interface EncryptionStatus {
  initialized?: unknown;
  locked?: unknown;
  protection: string;
  systemKey?: unknown;
  /** The people who may unlock it, for somebody who may not. */
  unlockedBy?: string[];
  /** A key is saved here. */
  holdsKeys?: unknown;
}

/** What was read last to see whether FLUJO is locked, and on which page. */
let read: { on: string; status: Promise<EncryptionStatus> } | undefined;

async function ask(workspace?: string): Promise<EncryptionStatus> {
  const response = await fetch(withWorkspaceUrl('/api/encryption/secure', workspace), { cache: 'no-store' });
  if (!response.ok) throw new Error('Encryption status unavailable');
  return response.json();
}

export function readEncryptionStatus(workspace: string): Promise<EncryptionStatus> {
  read = { on: window.location.href, status: ask(workspace) };
  return read.status;
}

/** The same for a part of the page that opened with that question. It is given out once: later, or on another page, it would be old. */
export function encryptionStatusOfThisPage(): Promise<EncryptionStatus> {
  const known = read?.on === window.location.href ? read.status : undefined;
  read = undefined;
  return known ?? ask();
}
