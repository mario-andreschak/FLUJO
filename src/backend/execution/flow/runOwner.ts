// Which FLUJO process works on a saved run. Two of them can use the same data folder, and only one goes on with a run.
import { randomUUID } from 'node:crypto';
import { getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive } from '@/backend/services/enduringAgents/runtimeLock';
import type { RecoveryRecord, RunOwner } from '@/shared/types/execution/events';

declare global {
  /** Route bundles and hot reloads in one process are one owner. */
  var __flujoRecoveryOwnerId: string | undefined;
  var __flujoRunOwner: RunOwner | undefined;
}

const OWNER_ID = globalThis.__flujoRecoveryOwnerId ??= randomUUID();

export function recoveryOwnerId(): string {
  return OWNER_ID;
}

/** Asks the operating system once who this process is. From then on every run it works on names it. */
export async function learnRunOwner(): Promise<RunOwner> {
  return globalThis.__flujoRunOwner ??= await getRuntimeProcessIdentity();
}

/** Nobody works on the run of a chat that was in the trash. Whoever brings it back goes on with it. */
const FROM_TRASH: OwnerMark = { ownerId: 'from-trash' };

export function markFromTrash(recovery: RecoveryRecord): void {
  Object.assign(recovery, FROM_TRASH, { owner: undefined });
}

export const isFromTrash = (mark: OwnerMark | undefined): boolean => mark?.ownerId === FROM_TRASH.ownerId;

export type OwnerMark = Pick<RecoveryRecord, 'ownerId' | 'owner'>;

export function ownMark(): OwnerMark {
  return { ownerId: OWNER_ID, owner: globalThis.__flujoRunOwner };
}

/** With the time, so that another FLUJO sees that its copy of the chat is outdated. */
export function markOwnRun(recovery: RecoveryRecord): void {
  const now = Date.now();
  Object.assign(recovery, ownMark(), { ownerHeartbeatAt: now, updatedAt: now });
}

export async function isOwnerAlive({ ownerId, owner }: OwnerMark): Promise<boolean> {
  return ownerId === OWNER_ID || (owner !== undefined && await isRuntimeProcessIdentityAlive(owner));
}

/** Another FLUJO works on this run right now. */
export async function isAtWorkElsewhere(mark: OwnerMark | undefined): Promise<boolean> {
  return mark !== undefined && mark.ownerId !== OWNER_ID && isOwnerAlive(mark);
}
