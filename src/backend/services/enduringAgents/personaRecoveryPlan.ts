import { PersonaRecoveryDestinationError } from './personaRecoveryError';
import { createHash } from 'node:crypto';
import {
  PersonaActivitySchema, PersonaSchema, PersonaWorkItemSchema, BehaviorMaintenanceRunSchema,
  PersonaDeletionTombstoneSchema,
} from '@/shared/types/enduringAgent';
import { assertValidWorkspaceName } from '@/utils/workspace';
import {
  CONVERSATION_FILE_FOLDERS,
  portableConversationStateFile,
} from '@/backend/execution/flow/conversationFiles';
import { PERSONA_SHARDED_COLLECTIONS } from '@/utils/storage/backend';
import { canonicalJson } from './behaviorRevisions';
import { ENDURING_AGENT_COLLECTIONS as c } from './collections';
import { chatFileLines } from '@/backend/services/backups/chatFile';
import { openZipInput } from '@/backend/utils/zip/zipFile';
import type { ZipInput } from '@/backend/utils/zip/zipReader';
import { readPersonaRecoveryChat, validatePersonaRecoveryArchive } from './personaRecoveryArchive';
import { openPersonaRecoveryZip, personaRecoveryDigest, personaRecoveryFile, type PersonaRecoveryFile } from './personaRecoveryZip';
import { mergePersonaRecoveryOrigins } from './personaRecoveryOrigins';
import type { PersonaRecoveryRestorePreview } from '@/shared/types/personaRecovery';

export type { PersonaRecoveryRestorePreview } from '@/shared/types/personaRecovery';
export interface PersonaRecoveryRestorePlan {
  preview: PersonaRecoveryRestorePreview;
  /** Fixed, validated destinations relative to a private staging workspace. They are read from the archive until `close`. */
  files: PersonaRecoveryFile[];
  /** How much there is to write. */
  bytes: number;
  close(): Promise<void>;
}
export interface PersonaRecoveryPlanOptions {
  signal?: AbortSignal;
  onProgress?: (bytesDone: number, bytesTotal: number) => void;
}
/** The archive itself stays in the restored workspace. */
export const PERSONA_RECOVERY_SOURCE = 'db/persona-recovery/source.zip';
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const sharded = new Set<string>(PERSONA_SHARDED_COLLECTIONS);

/** Old conversation evidence remains readable, and is never gone on with. */
async function* readOnlyChat(file: PersonaRecoveryFile): AsyncGenerator<Buffer> {
  const { messages, ...state } = await readPersonaRecoveryChat(file);
  // The archive bit is enforced by the ordinary conversation API, including follow-ups and debug resume.
  state.personaArchived = true;
  for (const key of ['executionAuthority', 'personaCoreAppRefs', 'codexSessions', 'recovery',
    'activeSubflowInvocationByNode', 'subflowSessions', 'meetingTurn', 'mcpSkillSelections']) delete state[key];
  if (!['completed', 'error', 'capped'].includes(String(state.status))) state.status = 'error';
  yield* chatFileLines(state, messages as unknown[]);
}

/** Deterministic preflight of the archive in a file. No destination file is touched until this succeeds. */
export async function planPersonaRecoveryRestore(archive: string, destinationWorkspace: string, options: PersonaRecoveryPlanOptions = {}): Promise<PersonaRecoveryRestorePlan> {
  assertValidWorkspaceName(destinationWorkspace);
  const input = await openZipInput(archive);
  try {
    return { ...await planFrom(input, destinationWorkspace, options), close: input.close };
  } catch (error) {
    await input.close();
    throw error;
  }
}

export async function previewPersonaRecoveryRestore(...request: Parameters<typeof planPersonaRecoveryRestore>): Promise<PersonaRecoveryRestorePreview> {
  const plan = await planPersonaRecoveryRestore(...request);
  await plan.close();
  return plan.preview;
}

async function planFrom(input: ZipInput, destinationWorkspace: string, { signal, onProgress }: PersonaRecoveryPlanOptions) {
  const members = await openPersonaRecoveryZip(input);
  const bytesOf = (all: readonly PersonaRecoveryFile[]) => all.reduce((sum, { size = 0 }) => sum + size, 0);
  const total = bytesOf(members) + input.size;
  let done = 0;
  const passed = (bytes: number) => { signal?.throwIfAborted(); onProgress?.(done += bytes, total); };
  passed(0);
  const recovery = await validatePersonaRecoveryArchive(members, passed);
  if (destinationWorkspace.toLowerCase() === recovery.manifest.sourceWorkspace.toLowerCase()) {
    throw new PersonaRecoveryDestinationError('Persona recovery requires a new workspace name; it never overwrites the source.');
  }
  const files: PersonaRecoveryFile[] = [];
  const digests = new Map(recovery.manifest.files.map(({ path, sha256 }) => [path, sha256]));
  /** What is copied or made from a file of the archive is known by that file. */
  const contents: Array<{ path: string; sha256: string }> = [];
  const add = (file: PersonaRecoveryFile, sha256: string) => { files.push(file); contents.push({ path: file.path, sha256 }); };
  const changes: Record<string, number> = {};
  const restoredCounts: Record<string, number> = {};
  const sourceFiles = new Map(recovery.files.map((file) => [file.path, file]));
  const changed = (reason: string) => { changes[reason] = (changes[reason] ?? 0) + 1; };
  for (const record of recovery.graph.records) {
    if (record.evidenceOnly || record.collection === c.deletionTombstones) {
      changed('records_kept_as_recovery_evidence');
      continue;
    }
    let value = record.parsed;
    const sourcePath = sharded.has(record.collection)
      ? `records/${record.collection}/${value.personaId}/${record.id}.json`
      : `records/${record.collection}/${record.id}.json`;
    const source = sourceFiles.get(sourcePath) ?? sourceFiles.get(`records/${record.collection}/${record.id}.json`)!;
    let bytes: Buffer | undefined;
    const at = Math.max(recovery.manifest.capturedAt, Number(value.updatedAt ?? value.createdAt ?? 0)) + 1;
    if (record.collection === c.personas) {
      value = PersonaSchema.parse({
        ...value, lifecycleState: 'disabled', autonomyLevel: 'locked', updatedAt: at,
        composition: value.composition ? { ...(value.composition as object), appRefs: [] } : undefined,
      });
      changed('personas_disabled_and_learning_locked');
      bytes = json(value);
    } else if (record.collection === c.workItems) {
      value = structuredClone(value);
      if (value.goal) {
        const goal = value.goal as Record<string, unknown>;
        for (const key of Object.keys(goal)) if (key.startsWith('pending') || key === 'nextRunAt') delete goal[key];
        if (goal.state !== 'completed' && goal.state !== 'stopped') { goal.state = 'paused'; changed('goals_paused'); }
      }
      if (value.status === 'in_progress') { value.status = 'open'; changed('interrupted_tasks_returned_to_backlog'); }
      if (value.parentGoalId && value.status !== 'completed' && value.status !== 'cancelled') value.goalControlState = 'paused';
      delete value.revokedGoalDispatchId;
      value.updatedAt = at;
      value = PersonaWorkItemSchema.parse(value);
      bytes = json(value);
    } else if (record.collection === c.activities && !['completed', 'cancelled', 'error'].includes(String(value.status))) {
      value = PersonaActivitySchema.parse({
        ...value, status: 'cancelled', completedAt: at, updatedAt: at,
        interruptionRequestedAt: undefined, interruptionRequestedByMailboxItemId: undefined,
      });
      changed('unfinished_activities_cancelled');
      bytes = json(value);
    } else if (record.collection === c.behaviorMaintenanceRuns && !['completed', 'failed', 'cancelled', 'awaiting_review'].includes(String(value.state))) {
      value = BehaviorMaintenanceRunSchema.parse({
        ...value, state: 'cancelled', completedAt: at, updatedAt: at,
        diagnosisLeaseId: undefined, diagnosisLeaseExpiresAt: undefined, reasonCode: 'recovery_requires_review',
      });
      changed('unfinished_maintenance_cancelled');
      bytes = json(value);
    }
    const relative = sharded.has(record.collection)
      ? `db/${record.collection}/${value.personaId}/${record.id}.json`
      : `db/${record.collection}/${record.id}.json`;
    if (bytes) add(personaRecoveryFile(relative, bytes), digest(bytes));
    else add({ ...source, path: relative }, digests.get(source.path)!);
    restoredCounts[record.collection] = (restoredCounts[record.collection] ?? 0) + 1;
  }
  for (const file of recovery.files) {
    const kind = file.path.split('/')[0];
    if (kind === 'flows' || kind === 'flow-versions' || kind === 'model-turns' || kind === CONVERSATION_FILE_FOLDERS.logs) {
      add({ ...file, path: `db/${file.path}` }, digests.get(file.path)!);
    } else if (kind === 'home') {
      add({ ...file, path: file.path.replace('home/', 'userdata/personas/') }, digests.get(file.path)!);
    }
  }
  for (const conversationId of recovery.conversations.keys()) {
    const file = sourceFiles.get(`conversations/${conversationId}.json`)!;
    add({ path: portableConversationStateFile(conversationId), size: file.size, chunks: () => readOnlyChat(file) }, digests.get(file.path)!);
    changed('conversations_made_read_only');
  }
  const origins = mergePersonaRecoveryOrigins([
    ...recovery.origins.tombstones,
    ...recovery.graph.records.filter((record) => record.collection === c.deletionTombstones)
      .map((record) => PersonaDeletionTombstoneSchema.parse(record.parsed)),
  ]);
  add(personaRecoveryFile('db/persona-recovery/origin.json', json(origins)), digest(json(origins)));
  // Retain the exact source archive, including the unmodified private records
  // and all excluded live queues/grants/leases. It is never extracted as work.
  const original: PersonaRecoveryFile = {
    path: PERSONA_RECOVERY_SOURCE, size: input.size,
    async *chunks() { for await (const chunk of input.range(0, input.size)) { signal?.throwIfAborted(); yield chunk; } },
  };
  const { bytes: archiveBytes, sha256: archiveSha256 } = await personaRecoveryDigest(original);
  passed(archiveBytes);
  add(original, archiveSha256);
  const details = {
    sourceWorkspace: recovery.manifest.sourceWorkspace, destinationWorkspace,
    captureId: recovery.manifest.captureId, capturedAt: recovery.manifest.capturedAt,
    archiveSha256, archiveBytes,
    sourceCounts: recovery.counts, restoredCounts, changes,
    requiredModelIds: recovery.requiredModelIds, requiredAppNames: recovery.requiredAppNames,
  };
  const previewToken = digest(json({ ...details, files: contents }));
  const preview: PersonaRecoveryRestorePreview = { ...details, previewToken };
  files.push(personaRecoveryFile('db/persona-recovery/restore.json', Buffer.from(canonicalJson({ version: 1, ...preview }))));
  return { preview, files, bytes: bytesOf(files) };
}
