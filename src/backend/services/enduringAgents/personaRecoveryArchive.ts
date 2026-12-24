import { PersonaRecoveryBusyError, PersonaRecoveryError, PersonaRecoveryNewerError } from './personaRecoveryError';
import { constants } from 'node:buffer';
import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import type { Flow } from '@/shared/types/flow';
import { CONVERSATION_SUMMARY_VERSION } from '@/shared/types/conversationSummary';
import { CONVERSATION_FILE_FOLDERS } from '@/backend/execution/flow/conversationFiles';
import { isTurnFile, TURN_FILES } from '@/backend/execution/flow/modelTurnFrames';
import { parseModelTurnOutcomeRecord } from '@/shared/types/modelTurn';
import {
  EnduringAgentIdSchema, FlowSnapshotSchema, PersonaAttributionSchema, PersonaInstructionContextSchema,
} from '@/shared/types/enduringAgent';
import { assertValidWorkspaceName } from '@/utils/workspace';
import { PERSONA_SHARDED_COLLECTIONS } from '@/utils/storage/backend';
import { ENDURING_AGENT_COLLECTIONS as c } from './collections';
import { linesOf, readChatFile } from '@/backend/services/backups/chatFile';
import { canonicalJson, verifyBehaviorDependencies } from './behaviorRevisions';
import { validatePersonaRecoveryGraph, type PersonaRecoveryRecordInput } from './personaRecoveryGraph';
import { PERSONA_RECOVERY_RECORD_SPECS } from './personaRecoveryRecords';
import { PersonaRuntimeEventManifestSchema, PersonaRuntimeEventSchema } from './runtimeEvents';
import { PERSONA_RECOVERY_ORIGIN_PATH, PersonaRecoveryOriginsSchema, recoveryPersonaHash } from './personaRecoveryOrigins';
import { ModelTurnEntrySchema, ModelTurnMediaSchema, savedTurnsIn } from './personaRecoveryTurns';
import { personaRecoveryBytes, personaRecoveryDigest, PersonaRecoveryPaths, type PersonaRecoveryFile } from './personaRecoveryZip';

export const PERSONA_RECOVERY_MANIFEST = 'persona-recovery-manifest.json';
export const PERSONA_RECOVERY_EXCLUSIONS = [
  'model-and-app-connection-configurations', 'account-login-and-authentication-caches',
  'external-files-and-browser-profiles', 'installed-executables-and-runtime-caches',
  'non-persona-conversations', 'cross-system-tickets-meetings-schedules-and-statistics',
] as const;
const decoder = new TextDecoder('utf-8', { fatal: true });
const sharded = new Set<string>(PERSONA_SHARDED_COLLECTIONS);
const countsSchema = z.record(z.string(), z.number().int().nonnegative());
const CountSchema = z.number().int().nonnegative();
const ModelArchiveSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  entry: ModelTurnEntrySchema,
  canonicalMessages: z.array(z.unknown()), genericWire: z.array(z.unknown()), sdkRequest: z.unknown(),
  media: ModelTurnMediaSchema,
  provenance: z.array(z.unknown()).optional(), counts: countsSchema.optional(),
  visualCompaction: z.unknown().optional(), contextCompaction: z.unknown().optional(),
}).strict();
export const PersonaRecoveryManifestSchema = z.object({
  format: z.literal('flujo-persona-recovery'), version: z.literal(1), layoutVersion: z.literal(1),
  applicationVersion: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/),
  sourceWorkspace: z.string().refine((value) => { try { assertValidWorkspaceName(value); return true; } catch { return false; } }),
  captureId: z.uuid(), capturedAt: z.number().int().nonnegative(), generation: z.number().int().positive(),
  exclusions: z.array(z.enum(PERSONA_RECOVERY_EXCLUSIONS)),
  counts: countsSchema,
  requiredModelIds: z.array(z.string().min(1).max(256)), requiredAppNames: z.array(z.string().min(1).max(256)),
  files: z.array(z.object({
    path: z.string().min(1), bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict()),
}).strict();
export type PersonaRecoveryManifest = z.infer<typeof PersonaRecoveryManifestSchema>;
type ObjectValue = Record<string, unknown>;

export function parsePersonaRecoveryJson(bytes: Buffer, label: string): ObjectValue {
  let value: unknown;
  try { value = JSON.parse(decoder.decode(bytes)); } catch { throw new PersonaRecoveryError(`Invalid UTF-8 JSON in Persona recovery ${label}.`); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PersonaRecoveryError(`Expected an object in Persona recovery ${label}.`);
  return value as ObjectValue;
}

const record = async (file: PersonaRecoveryFile) => parsePersonaRecoveryJson(await personaRecoveryBytes(file), file.path);

/** A chat, one message after the other where its file allows that. */
export async function readPersonaRecoveryChat({ path, chunks }: PersonaRecoveryFile): Promise<ObjectValue> {
  const value = await readChatFile(chunks()).catch(error => {
    if (error instanceof SyntaxError) throw new PersonaRecoveryError(`Invalid UTF-8 JSON in Persona recovery ${path}.`);
    throw error;
  });
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PersonaRecoveryError(`Expected an object in Persona recovery ${path}.`);
  return value as ObjectValue;
}

async function* events({ path, chunks }: PersonaRecoveryFile): AsyncGenerator<ObjectValue> {
  let last: number | undefined;
  const watched = async function* () {
    for await (const chunk of chunks()) {
      last = chunk.at(-1) ?? last;
      yield chunk;
    }
  };
  for await (const line of linesOf(watched())) if (line.length) yield parsePersonaRecoveryJson(line, path);
  if (last !== undefined && last !== 10) throw new PersonaRecoveryError(`Incomplete recovery event log: ${path}`);
}

async function beginsWith({ chunks }: PersonaRecoveryFile, start: Buffer): Promise<boolean> {
  let read = Buffer.alloc(0);
  for await (const chunk of chunks()) {
    read = Buffer.concat([read, chunk.subarray(0, start.length)]);
    if (read.length >= start.length) break;
  }
  return read.subarray(0, start.length).equals(start);
}

function id(value: unknown): string { return EnduringAgentIdSchema.parse(value); }
function jsonId(filename: string): string {
  if (!filename.endsWith('.json')) throw new PersonaRecoveryError('Unsupported recovery record filename.');
  return id(filename.slice(0, -5));
}

const SQLITE = Buffer.from('SQLite format 3\0');
/** A database that a program may be writing cannot be copied as a file. */
export const isPersonaRecoveryDatabase = async (file: PersonaRecoveryFile): Promise<boolean> =>
  /(?:-wal|-shm|-journal)$/i.test(file.path) || beginsWith(file, SQLITE);

/**
 * Validate captured inputs before producing a manifest, and again on restore. One file is read at a time; of a chat
 * only what it says about itself stays in memory, not its messages.
 */
export async function inspectPersonaRecoveryFiles(files: readonly PersonaRecoveryFile[], sourceWorkspace: string) {
  assertValidWorkspaceName(sourceWorkspace);
  const byPath = new Map<string, PersonaRecoveryFile>();
  const paths = new PersonaRecoveryPaths();
  const records: PersonaRecoveryRecordInput[] = [];
  const flows = new Map<string, Flow>();
  const conversations = new Map<string, ObjectValue>();
  const counts: Record<string, number> = Object.fromEntries(Object.keys(PERSONA_RECOVERY_RECORD_SPECS).map((key) => [key, 0]));
  for (const file of files) {
    if (file.path === PERSONA_RECOVERY_MANIFEST) throw new PersonaRecoveryError('Duplicate recovery input path.');
    paths.reserve(file.path);
    byPath.set(file.path, file);
    const [kind, collection, ...tail] = file.path.split('/');
    if (kind === 'records') {
      if (!Object.prototype.hasOwnProperty.call(PERSONA_RECOVERY_RECORD_SPECS, collection)
        || tail.length < 1 || tail.length > 2 || (tail.length === 2 && !sharded.has(collection))) {
        throw new PersonaRecoveryError('Unsupported recovery collection layout.');
      }
      const value = await record(file);
      if (tail.length === 2 && id(tail[0]) !== value.personaId) throw new PersonaRecoveryError('Recovery record is in another Persona shard.');
      records.push({ collection, storageId: jsonId(tail[tail.length - 1]), value });
      counts[collection]++;
    } else if (kind === 'flows') {
      if (tail.length) throw new PersonaRecoveryError('Invalid recovery Flow path.');
      const flow = FlowSnapshotSchema.parse(await record(file));
      if (flow.id !== jsonId(collection)) throw new PersonaRecoveryError('Recovery Flow storage identity mismatch.');
      flows.set(flow.id, flow);
      counts.flows = (counts.flows ?? 0) + 1;
    } else if (kind === 'conversations') {
      if (tail.length) throw new PersonaRecoveryError('Invalid recovery conversation path.');
      const conversationId = jsonId(collection);
      const { messages, ...value } = await readPersonaRecoveryChat(file);
      if ((value.conversationId !== undefined && value.conversationId !== conversationId)
        || !Array.isArray(messages) || typeof value.flowId !== 'string') throw new PersonaRecoveryError('Invalid recovery conversation snapshot.');
      if (value.executionAuthority !== undefined || value.personaCoreAppRefs !== undefined || value.ephemeral === true) {
        throw new PersonaRecoveryError('Recovery conversation contains runtime-only authority.');
      }
      conversations.set(conversationId, value);
      counts.conversations = (counts.conversations ?? 0) + 1;
    }
  }
  const graph = validatePersonaRecoveryGraph(records, sourceWorkspace);
  const activities = new Map(graph.records.filter((record) => record.collection === c.activities)
    .map((record) => [`${record.parsed.personaId}\0${record.id}`, record.parsed]));
  const originFile = byPath.get(PERSONA_RECOVERY_ORIGIN_PATH);
  const origins = originFile ? PersonaRecoveryOriginsSchema.parse(await record(originFile))
    : { id: 'origin' as const, version: 1 as const, tombstones: [] };
  const personas = new Set(graph.records.filter((record) => record.collection === c.personas).map((record) => record.id));
  for (const personaId of personas) {
    if (origins.tombstones.some((record) => record.personaIdHash === recoveryPersonaHash(record.workspaceId, personaId))) {
      throw new PersonaRecoveryError('A recovery deletion origin forbids restoring this live Persona.');
    }
  }
  const tombstones = new Set(graph.records.filter((record) => record.collection === c.deletionTombstones).map((record) => record.parsed.personaIdHash));
  const deletedOwner = (owner: string) => tombstones.has(recoveryPersonaHash(sourceWorkspace, owner))
    || origins.tombstones.some((record) => record.personaIdHash === recoveryPersonaHash(record.workspaceId, owner));
  const ownerExists = (owner: string) => personas.has(owner) || deletedOwner(owner);
  const requirePath = (name: string) => {
    const file = byPath.get(name);
    if (!file) throw new PersonaRecoveryError(`Recovery archive is missing ${name}.`);
    return file;
  };
  for (const flowId of graph.flowRefs) if (!flows.has(flowId)) throw new PersonaRecoveryError(`Recovery archive is missing Flow ${flowId}.`);
  for (const conversationId of graph.conversationRefs) requirePath(`conversations/${conversationId}.json`);
  const modelIds = new Set<string>();
  const appNames = new Set<string>();
  const conversationFamily = new Map<string, Set<string>>();
  const attributedConversations = new Set(graph.conversationRefs);
  const checkFlow = (input: unknown, checkDependencies: boolean) => {
    const flow = FlowSnapshotSchema.parse(input);
    const nodeIds = new Set(flow.nodes.map((node) => node.id));
    if (nodeIds.size !== flow.nodes.length) throw new PersonaRecoveryError('Recovery Flow has duplicate node identities.');
    if (flow.personaOwnership && !ownerExists(id(flow.personaOwnership.personaId))) throw new PersonaRecoveryError('Recovery Flow belongs to an unknown Persona.');
    if (flow.executionDependencies) {
      verifyBehaviorDependencies(flow);
      for (const dependency of flow.executionDependencies.flows) checkFlow(dependency.flowSnapshot, false);
    }
    for (const node of flow.nodes) {
      const props = node.data.properties ?? {};
      if (typeof props.boundModel === 'string' && props.boundModel) modelIds.add(props.boundModel);
      if (typeof props.model === 'string' && props.model) modelIds.add(props.model);
      if (typeof props.modelId === 'string' && props.modelId) modelIds.add(props.modelId);
      if (typeof props.boundServer === 'string' && props.boundServer) appNames.add(props.boundServer);
      if (checkDependencies && !flow.executionDependencies) {
        const dependencies = [props.subflowId, ...(Array.isArray(props.parallelSubflowIds) ? props.parallelSubflowIds : [])];
        for (const ref of dependencies) if (typeof ref === 'string' && ref && !flows.has(ref)) throw new PersonaRecoveryError(`Recovery archive is missing callable Flow ${ref}.`);
      }
    }
    return flow;
  };
  for (const flow of flows.values()) checkFlow(flow, true);
  for (const record of graph.records) {
    const value = record.parsed;
    // Historical definitions are complete evidence even if a formerly callable
    // mutable Flow was later removed. Current authoring Flows are checked above.
    if (value.flowSnapshot) checkFlow(value.flowSnapshot, false);
    if (value.candidateFlow) checkFlow(value.candidateFlow, false);
    if (record.collection === c.roleVersions) {
      if (value.coreFlowTemplate) checkFlow(value.coreFlowTemplate, true);
      for (const slot of value.behaviorSlots as ObjectValue[]) checkFlow(slot.flowTemplate, true);
      if (typeof value.defaultModelId === 'string') modelIds.add(value.defaultModelId);
    }
    if (record.collection === c.appGrants) appNames.add(value.mcpServerName as string);
    if (record.collection === c.personas) {
      for (const app of (value.composition as ObjectValue | undefined)?.appRefs as string[] ?? []) appNames.add(app);
    }
  }
  for (const [conversationId, value] of conversations) {
    const attribution = value.personaAttribution ? PersonaAttributionSchema.parse(value.personaAttribution) : undefined;
    const owner = attribution?.personaId ?? value.personaTargetId;
    const attributedActivity = attribution?.activityId ? activities.get(`${owner}\0${attribution.activityId}`) : undefined;
    // A crash can leave the conversation projection at "running" after its
    // Activity and dispatch have durably failed. Preserve that evidence without
    // pretending it is live; the graph rejects active leases/running dispatches
    // and restore makes every old conversation read-only.
    if (value.status === 'running' && value.personaArchived !== true
      && (!attributedActivity || !['completed', 'error', 'cancelled'].includes(String(attributedActivity.status)))) {
      throw new PersonaRecoveryBusyError('Persona conversation must finish or pause before recovery capture.');
    }
    if (owner !== undefined && !ownerExists(id(owner))) throw new PersonaRecoveryError('Recovery conversation belongs to an unknown Persona.');
    if (owner !== undefined || value.personaArchived === true) attributedConversations.add(conversationId);
    if (value.parentConversationId) requirePath(`conversations/${id(value.parentConversationId)}.json`);
    if (value.rootConversationId) requirePath(`conversations/${id(value.rootConversationId)}.json`);
    for (const parent of [value.parentConversationId, value.rootConversationId]) {
      if (parent === undefined || parent === null) continue;
      const parentId = id(parent);
      const from = conversationFamily.get(conversationId) ?? new Set<string>();
      from.add(parentId); conversationFamily.set(conversationId, from);
      const to = conversationFamily.get(parentId) ?? new Set<string>();
      to.add(conversationId); conversationFamily.set(parentId, to);
    }
    if (value.flowSnapshot) {
      const flow = checkFlow(value.flowSnapshot, false);
      if (flow.id !== value.flowId) throw new PersonaRecoveryError('Recovery conversation Flow snapshot identity mismatch.');
    } else if (!flows.has(value.flowId as string)) throw new PersonaRecoveryError('Recovery conversation is missing its Flow definition.');
    if (attribution?.activityId) {
      const activity = attributedActivity;
      if (!activity && !deletedOwner(owner as string)) throw new PersonaRecoveryError('Recovery conversation is missing its attributed Activity.');
      if (activity && !value.parentConversationId && activity.conversationId !== conversationId) throw new PersonaRecoveryError('Recovery conversation does not match its Activity.');
    }
    if (value.personaInstructionContext) {
      const context = PersonaInstructionContextSchema.parse(value.personaInstructionContext);
      if (context.personaId !== owner || context.activityId !== attribution?.activityId) throw new PersonaRecoveryError('Recovery conversation context ownership mismatch.');
      const activity = activities.get(`${owner}\0${context.activityId}`);
      if (activity && canonicalJson(context) !== canonicalJson(activity.instructionContext)) {
        throw new PersonaRecoveryError('Recovery conversation changed its frozen Activity instructions.');
      }
    }
  }
  const connected = [...attributedConversations];
  for (let index = 0; index < connected.length; index++) {
    for (const related of conversationFamily.get(connected[index]) ?? []) {
      if (!attributedConversations.has(related)) { attributedConversations.add(related); connected.push(related); }
    }
  }
  if ([...conversations.keys()].some((conversationId) => !attributedConversations.has(conversationId))) {
    throw new PersonaRecoveryError('Recovery includes an unrelated conversation.');
  }
  const checkMedia = (conversationId: string, media: z.infer<typeof ModelTurnMediaSchema>) => {
    for (const { sha256, byteLength } of media) {
      if (requirePath(`model-turns/${conversationId}/media/${sha256}`).size !== byteLength) throw new PersonaRecoveryError('Recovery media length mismatch.');
    }
  };
  for (const [name, file] of byPath) {
    if (name === PERSONA_RECOVERY_ORIGIN_PATH) continue;
    if (name === 'evidence/recovery-source.zip') {
      // Opaque prior recovery evidence. Never recursively inflate or install
      // any of its records as authority; it remains available for owner review.
      if (!await beginsWith(file, Buffer.from('PK\x03\x04'))) throw new PersonaRecoveryError('Invalid prior recovery archive evidence.');
      counts.recoverySourceArchives = 1;
      continue;
    }
    const [kind, first, second, third, ...rest] = name.split('/');
    if (kind === 'records' || kind === 'flows' || kind === 'conversations') continue;
    counts[kind] = (counts[kind] ?? 0) + 1;
    if (kind === 'flow-versions') {
      if (!second || third || !flows.has(id(first))) throw new PersonaRecoveryError('Invalid recovery Flow version path.');
      const value = await record(file);
      if (value.versionId !== jsonId(second) || value.flowId !== first || !Number.isFinite(value.savedAt)
        || checkFlow(value.flow, false).id !== first) throw new PersonaRecoveryError('Recovery Flow version identity mismatch.');
    } else if (kind === CONVERSATION_FILE_FOLDERS.logs || kind === CONVERSATION_FILE_FOLDERS.summaries) {
      const conversationId = kind === CONVERSATION_FILE_FOLDERS.logs && first.endsWith('.jsonl') ? id(first.slice(0, -6)) : jsonId(first);
      if (second || !conversations.has(conversationId)) throw new PersonaRecoveryError('Orphan recovery conversation artifact.');
      if (kind === CONVERSATION_FILE_FOLDERS.summaries) {
        const summary = await record(file);
        const conversation = conversations.get(conversationId)!;
        const attribution = conversation.personaAttribution as ObjectValue | undefined;
        if (summary.id !== conversationId || typeof summary.title !== 'string'
          || !Number.isFinite(summary.createdAt) || !Number.isFinite(summary.updatedAt)
          || !Number.isInteger(summary.version) || Number(summary.version) < 1 || Number(summary.version) > CONVERSATION_SUMMARY_VERSION
          || (summary.personaId !== undefined && summary.personaId !== (attribution?.personaId ?? conversation.personaTargetId))) {
          throw new PersonaRecoveryError('Recovery conversation summary identity or version mismatch.');
        }
      } else {
        let seq = -1;
        for await (const event of events(file)) {
          if (event.conversationId !== undefined && event.conversationId !== conversationId) throw new PersonaRecoveryError('Recovery conversation log identity mismatch.');
          if (typeof event.type !== 'string' || (event.seq !== undefined && (!Number.isSafeInteger(event.seq) || Number(event.seq) < -1))) {
            throw new PersonaRecoveryError('Invalid recovery conversation log sequence.');
          }
          // The production transcript projector supports pre-#261 logs and
          // reads in file order. Keep their exact evidence, report anomalies,
          // and never use these old logs as resumable authority after restore.
          if (event.seq === undefined || Number(event.seq) <= seq) {
            counts.conversationLogSequenceAnomalies = (counts.conversationLogSequenceAnomalies ?? 0) + 1;
          }
          if (event.seq !== undefined) seq = Math.max(seq, Number(event.seq));
        }
      }
    } else if (kind === 'model-turns') {
      if (!conversations.has(id(first)) || !second || rest.length) throw new PersonaRecoveryError('Orphan recovery model-turn artifact.');
      if (second === 'media') {
        if (!third || !/^[a-f0-9]{64}$/.test(third) || (await personaRecoveryDigest(file)).sha256 !== third) throw new PersonaRecoveryError('Recovery model media digest mismatch.');
        continue;
      }
      if (third) throw new PersonaRecoveryError('Invalid recovery model-turn path.');
      if (isTurnFile(second)) {
        if (second === TURN_FILES.log && byPath.has(`model-turns/${first}/${TURN_FILES.packed}`)) continue;
        const saved = Object.values(TURN_FILES).flatMap(turnFile => byPath.get(`model-turns/${first}/${turnFile}`) ?? []);
        for await (const { entry, media } of savedTurnsIn(first, saved)) {
          modelIds.add(entry.modelId);
          checkMedia(first, media);
        }
        continue;
      }
      if (second.endsWith('.outcome.json')) {
        const dispatchId = id(second.slice(0, -13));
        try {
          parseModelTurnOutcomeRecord(await record(file), first, dispatchId);
        } catch {
          throw new PersonaRecoveryError('Invalid recovery model-turn outcome record.');
        }
        requirePath(`model-turns/${first}/${dispatchId}.v2.json.gz`);
        continue;
      }
      if (!second.endsWith('.json.gz')) throw new PersonaRecoveryError('Invalid recovery model-turn path.');
      const version = second.endsWith('.v2.json.gz') ? 2 : 1;
      const dispatchId = id(second.slice(0, version === 2 ? -11 : -8));
      if (version === 1 && byPath.has(`model-turns/${first}/${dispatchId}.v2.json.gz`)) {
        throw new PersonaRecoveryError('Duplicate recovery model dispatch.');
      }
      let expanded: Buffer;
      const packed = await personaRecoveryBytes(file);
      try { expanded = gunzipSync(packed, { maxOutputLength: constants.MAX_STRING_LENGTH }); }
      catch { throw new PersonaRecoveryError('Recovery model archive is invalid.'); }
      const value = ModelArchiveSchema.parse(parsePersonaRecoveryJson(expanded, name));
      const { entry } = value;
      if (value.version !== version || entry.archiveVersion !== version || (version === 2 && entry.outcome !== 'running')
        || entry.id !== dispatchId || entry.conversationId !== first || entry.mediaCount !== value.media.length
        || entry.canonicalMessageCount !== value.canonicalMessages.length || entry.wireMessageCount !== value.genericWire.length
        || new Set(value.media.map((media) => media.id)).size !== value.media.length) {
        throw new PersonaRecoveryError('Invalid recovery model-turn snapshot.');
      }
      modelIds.add(entry.modelId);
      checkMedia(first, value.media);
    } else if (kind === 'home') {
      if (!personas.has(id(first)) || !second) throw new PersonaRecoveryError('Recovery home belongs to an unknown Persona.');
      if (await isPersonaRecoveryDatabase(file)) throw new PersonaRecoveryError('Close and export Persona home databases before recovery capture.');
    } else if (kind === 'evidence' && first === 'runtime-events') {
      if (!personas.has(id(second)) || !third || rest.length) throw new PersonaRecoveryError('Invalid recovery runtime-event path.');
      if (third === 'manifest.json') {
        const manifest = PersonaRuntimeEventManifestSchema.parse(await record(file));
        if (manifest.personaId !== second || manifest.workspaceId !== sourceWorkspace) throw new PersonaRecoveryError('Runtime-event manifest ownership mismatch.');
        const names = new Set(manifest.segments.map((segment) => segment.name));
        if (names.size !== manifest.segments.length || manifest.segments.at(-1)?.name !== manifest.activeSegment) {
          throw new PersonaRecoveryError('Invalid recovery runtime-event segment inventory.');
        }
        let previous = -1;
        for (const segment of manifest.segments) {
          const content = requirePath(`evidence/runtime-events/${second}/${segment.name}`);
          let count = 0;
          let begin: number | undefined;
          let last = -1;
          for await (const line of events(content)) {
            const { seq } = PersonaRuntimeEventSchema.parse(line);
            if (seq <= Math.max(previous, last)) throw new PersonaRecoveryError('Recovery runtime-event segments overlap or are out of order.');
            count++;
            begin ??= seq;
            last = seq;
          }
          const active = segment.name === manifest.activeSegment;
          if (active ? segment.closedAt !== undefined : segment.closedAt === undefined) {
            throw new PersonaRecoveryError('Recovery runtime-event segment closure mismatch.');
          }
          // Active-segment metadata is persisted at rotation, not on every append.
          if ((active && (segment.bytes > content.size! || segment.eventCount > count))
            || (!active && (segment.bytes !== content.size || segment.eventCount !== count || segment.lastSeq !== last))
            || (begin !== undefined && segment.firstSeq !== begin)) {
            throw new PersonaRecoveryError('Recovery runtime-event segment metadata mismatch.');
          }
          previous = Math.max(previous, last);
        }
        const prefix = `evidence/runtime-events/${second}/`;
        for (const candidate of byPath.keys()) {
          if (candidate.startsWith(prefix) && candidate.endsWith('.jsonl') && candidate !== `${prefix}legacy.jsonl`
            && !names.has(candidate.slice(prefix.length))) throw new PersonaRecoveryError('Unindexed recovery runtime-event segment.');
        }
      } else if (third === 'legacy.jsonl' || /^segment-\d{6}\.jsonl$/.test(third)) {
        if (third !== 'legacy.jsonl') requirePath(`evidence/runtime-events/${second}/manifest.json`);
        let seq = -1;
        for await (const line of events(file)) {
          const event = PersonaRuntimeEventSchema.parse(line);
          if (event.personaId !== second || event.workspaceId !== sourceWorkspace || event.seq <= seq) throw new PersonaRecoveryError('Runtime-event ownership or ordering mismatch.');
          seq = event.seq;
        }
      } else throw new PersonaRecoveryError('Unsupported runtime-event recovery artifact.');
    } else throw new PersonaRecoveryError('Unsupported Persona recovery artifact.');
  }
  counts.deletionOrigins = origins.tombstones.length;
  return { graph, flows, conversations, origins, counts, requiredModelIds: [...modelIds].sort(), requiredAppNames: [...appNames].sort() };
}

export function createPersonaRecoveryManifest(
  inspected: Pick<Awaited<ReturnType<typeof inspectPersonaRecoveryFiles>>, 'counts' | 'requiredModelIds' | 'requiredAppNames'>,
  files: PersonaRecoveryManifest['files'],
  capture: Pick<PersonaRecoveryManifest, 'sourceWorkspace' | 'applicationVersion' | 'captureId' | 'capturedAt' | 'generation'>,
): PersonaRecoveryManifest {
  const { sourceWorkspace, applicationVersion, captureId, capturedAt, generation } = capture;
  return PersonaRecoveryManifestSchema.parse({
    format: 'flujo-persona-recovery', version: 1, layoutVersion: 1, sourceWorkspace, applicationVersion, captureId, capturedAt, generation,
    exclusions: [...PERSONA_RECOVERY_EXCLUSIONS], counts: inspected.counts,
    requiredModelIds: inspected.requiredModelIds, requiredAppNames: inspected.requiredAppNames,
    files: [...files].sort((a, b) => a.path.localeCompare(b.path)),
  });
}

/** `onRead` is told how many more bytes were read and compared. */
export async function validatePersonaRecoveryArchive(files: readonly PersonaRecoveryFile[], onRead: (bytes: number) => void = () => undefined) {
  const manifests = files.filter((file) => file.path === PERSONA_RECOVERY_MANIFEST);
  if (manifests.length !== 1) throw new PersonaRecoveryError('Recovery archive must contain exactly one manifest.');
  const stored = await record(manifests[0]);
  if (stored.format === 'flujo-persona-recovery' && Number(stored.version) > 1) {
    throw new PersonaRecoveryNewerError('A newer FLUJO made this recovery backup. Update FLUJO on this computer first.');
  }
  const manifest = PersonaRecoveryManifestSchema.parse(stored);
  const payload = files.filter((file) => file.path !== PERSONA_RECOVERY_MANIFEST);
  const inspected = await inspectPersonaRecoveryFiles(payload, manifest.sourceWorkspace);
  const contents: PersonaRecoveryManifest['files'] = [];
  for (const file of payload) {
    const content = await personaRecoveryDigest(file);
    contents.push({ path: file.path, ...content });
    onRead(content.bytes);
  }
  const expected = createPersonaRecoveryManifest(inspected, contents, manifest);
  if (canonicalJson(expected) !== canonicalJson(manifest)) throw new PersonaRecoveryError('Recovery manifest does not match its complete contents.');
  return { manifest, files: payload, ...inspected };
}
