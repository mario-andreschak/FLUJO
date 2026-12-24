import { apiNameToStore, withApiNames } from '@/shared/apiNames';
import { flowApiName } from '@/shared/types/flow/apiName';
import { BundledFlujoWorkloadError } from '@/backend/services/security/bundledFlujoWorkload';
import { v4 as uuidv4 } from 'uuid';
import { Flow, FlowNode, HistoryEntry } from '@/shared/types/flow';
import { FlowSnapshotSchema } from '@/shared/types/enduringAgent';
import { withSavedSessionScopes } from '@/shared/utils/subflowSessions';
import { 
  FlowServiceResponse, 
  FlowOperationResponse, 
  FlowListResponse
} from '@/shared/types/flow';
import {
  loadItemForBackup,
  listCollectionItemEntriesStrict,
  saveCollectionItem,
  loadCollectionItem,
  deleteCollectionItem,
  listCollectionItemsWithStats,
  assertSafeCollectionId,
  migrateArrayFileToCollection,
} from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { Edge } from '@xyflow/react';
import { createLogger } from '@/utils/logger';
import { discardTrashItem, putInTrash } from '@/backend/services/trash';
import { forgetMachineChanges, itemChangedBy, noteItemSave } from '@/backend/services/fleet/machineChanges';
import {
  generatedFlowName,
  validateFlowDisplayName,
} from '@/utils/shared/flowNamePolicy';
import { DEFAULT_WORKSPACE, getCurrentWorkspace } from '@/utils/workspace';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import {
  archiveFlowVersion,
  listFlowVersions,
  getFlowVersion,
  wipeFlowVersions,
  FlowVersionRecord,
  FlowVersionSummary,
} from './flowVersions';
import {
  createFlowExecutionSnapshot,
  type FlowExecutionSnapshot,
} from './executionSnapshot';
import {
  erasePersonaOwnedFlowFilesWithinLock,
  inspectPersonaOwnedFlowsWithinLock,
  readStoredFlow,
  withFlowMutationLock,
} from './personaOwnedFlows';

export type { FlowExecutionSnapshot } from './executionSnapshot';

const log = createLogger('backend/services/flow/index');

export interface ConvertProcessToSubflowResponse extends FlowServiceResponse {
  parentFlow?: Flow;
  childFlow?: Flow;
  conflict?: boolean;
}

export interface MigrateMcpServerReferencesResponse extends FlowServiceResponse {
  migratedFlows: number;
  migratedReferences: number;
  failedFlowIds?: string[];
}

function canonicalizeFlow(value: unknown): Flow {
  return withSavedSessionScopes(FlowSnapshotSchema.parse(value));
}

/** Remove runtime/legacy data before a flow crosses the persistence boundary. */
function stripNonPersistedProperties(flow: Flow): void {
  // Issue #339: unattended behavior is derived from the invocation source. A
  // legacy request/file may still carry this removed field; mutate it away so
  // it cannot be re-persisted or returned by save routes.
  delete (flow as Flow & { unattended?: unknown }).unattended;

  for (const node of flow.nodes) {
    if (node.type !== 'process' || !node.data?.properties) continue;
    const properties = node.data.properties as Record<string, unknown>;
    delete properties.mcpNodes;
    delete properties.resourceNodes;
  }
}

// The flows snapshot is global-backed so every module instance shares ONE cache.
// In production (`next start`) the module instance that runs the scheduler/startup
// hook is NOT the one serving the Flow Builder / API routes; a plain per-instance
// field let the scheduler read a stale snapshot that predated a newly-created flow,
// so getFlow() returned null and the engine threw `Flow not found: <id>` on
// scheduled runs even though manual chat runs (fresh cache in that instance)
// worked. Same reasoning as SchedulerService's `global.__flujo_scheduler` and the
// MCP service's global recovery maps.
declare global {
  var __flujo_flowsCache: Flow[] | null | undefined;
  var __flujo_flowsCacheByWorkspace: Map<string, Flow[] | null> | undefined;
  // One-shot promise guarding the legacy-file -> per-flow-file migration so it
  // runs at most once per process (idempotent even if it somehow ran twice).
  var __flujo_flowsMigration: Promise<void> | undefined;
  var __flujo_flowsMigrationByWorkspace: Map<string, Promise<void>> | undefined;
}

function flowsCacheByWorkspace(): Map<string, Flow[] | null> {
  return global.__flujo_flowsCacheByWorkspace ??
    (global.__flujo_flowsCacheByWorkspace = new Map());
}

function flowsMigrationByWorkspace(): Map<string, Promise<void>> {
  return global.__flujo_flowsMigrationByWorkspace ??
    (global.__flujo_flowsMigrationByWorkspace = new Map());
}

// Flows are stored one file per flow under db/flows/<id>.json (the legacy layout
// was a single db/flows.json array, migrated on first access). StorageKey.FLOWS
// ('flows') doubles as the collection directory name and the legacy file's key.
const FLOWS_COLLECTION: string = StorageKey.FLOWS;
const FLOW_BEHAVIOR_RULES_BACKUP_COLLECTION = 'flow-behavior-rules-backups';

export interface FlowBehaviorRulesMigrationResult {
  migrated: number;
  alreadyCanonical: number;
  failed: number;
  failedFlowIds: string[];
}

/** What a version is about: how the agent works. Times (#108), the star and the folder are not part of it. */
function versionedContent(flow: Flow): string {
  const { createdAt: _createdAt, updatedAt: _updatedAt, favorite: _favorite, folder: _folder, ...rest } = flow;
  return JSON.stringify(rest);
}

interface SaveFlowOptions {
  expectedUpdatedAt?: number;
  /** Asked when a save changes how the agent works: whether what it replaces is kept as a version. Default: always. */
  keepsVersion?: (previous: Flow) => boolean | Promise<boolean>;
}

// Run the one-time migration from the legacy single-file array to per-flow
// files. Guarded by a global promise so concurrent callers share one run; on
// failure the guard is cleared so a later call can retry (the migration is
// idempotent, so retrying is safe).
async function ensureFlowsMigrated(): Promise<void> {
  const workspace = getCurrentWorkspace();
  const migrations = flowsMigrationByWorkspace();
  const existing = workspace === DEFAULT_WORKSPACE
    ? global.__flujo_flowsMigration
    : migrations.get(workspace);
  if (existing) return existing;

  const migration = (async () => {
      try {
        await migrateArrayFileToCollection<Flow>(StorageKey.FLOWS, FLOWS_COLLECTION, (f) => f.id);
      } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
        log.error('Flow storage migration failed', error);
        if (workspace === DEFAULT_WORKSPACE) global.__flujo_flowsMigration = undefined;
        else migrations.delete(workspace);
      }
    })();

  // Keep the legacy globals authoritative for the default workspace because
  // existing HMR/test reset hooks intentionally poke them directly.
  if (workspace === DEFAULT_WORKSPACE) global.__flujo_flowsMigration = migration;
  else migrations.set(workspace, migration);
  return migration;
}

/**
 * FlowService class provides a clean interface for flow-related operations
 * This is the core backend service that handles all flow operations
 */
export class FlowService { // Add export keyword here
  private async ownerExists(flow: Flow): Promise<boolean> {
    if (!flow.personaOwnership) return true;
    const { getPersona, getPersonaDeletionTombstone } = await import('@/backend/services/enduringAgents/store');
    const owner = flow.personaOwnership.personaId;
    return !await getPersonaDeletionTombstone(owner) && !!await getPersona(owner);
  }

  private async refreshOwnedFlows(flows: Flow[]): Promise<Flow[]> {
    const refreshed = await Promise.all(flows.map((flow) => flow.personaOwnership ? this.getFlow(flow.id) : flow));
    return refreshed.filter((flow): flow is Flow => flow !== null);
  }
  private get flowsCache(): Flow[] | null {
    const workspace = getCurrentWorkspace();
    return workspace === DEFAULT_WORKSPACE
      ? global.__flujo_flowsCache ?? null
      : flowsCacheByWorkspace().get(workspace) ?? null;
  }
  private set flowsCache(value: Flow[] | null) {
    const workspace = getCurrentWorkspace();
    if (workspace === DEFAULT_WORKSPACE) global.__flujo_flowsCache = value;
    else flowsCacheByWorkspace().set(workspace, value);
  }

  /**
   * Load all flows from storage
   */
  async loadFlows(): Promise<Flow[]> {
    try {
      const { flows, newlyNamed } = await this.cachedFlows();
      if (newlyNamed.length) {
        void withWorkspaceMutation(() => withFlowMutationLock(() => this.storeProgramNames(newlyNamed)))
          .catch(error => log.warn('Could not save the names for programs of agents with equal names; the next start tries again', error));
      }
      return this.refreshOwnedFlows(flows);
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      log.error('Failed to load flows', error);
      return [];
    }
  }

  /** The flows, read unless they are cached, and those that got a name for programs only now. */
  private async cachedFlows(): Promise<{ flows: Flow[]; newlyNamed: Flow[] }> {
    if (this.flowsCache) {
      log.debug('Using cached flows');
      return { flows: this.flowsCache, newlyNamed: [] };
    }

    log.debug('Loading flows from storage');
    await ensureFlowsMigrated();
    // Backfill server-managed timestamps for legacy flows (#108): flows saved
    // before createdAt/updatedAt existed have neither, so derive them from the
    // file's mtime (mirroring the conversations route). Read-only/in-memory —
    // the next real save persists the values; files are not rewritten here.
    const raw = await listCollectionItemsWithStats<Flow>(FLOWS_COLLECTION);
    const stored = raw.map(({ item, mtimeMs }) => {
      const canonical = canonicalizeFlow(item);
      if (canonical.createdAt != null && canonical.updatedAt != null) return canonical;
      const ts = Math.floor(mtimeMs);
      return {
        ...canonical,
        createdAt: canonical.createdAt ?? ts,
        updatedAt: canonical.updatedAt ?? ts,
      };
    });
    const flows = withApiNames(stored, flow => flow.name);
    this.flowsCache = flows;
    log.info('Loaded flows from storage', { count: flows.length });
    return { flows, newlyNamed: flows.filter((flow, index) => flow !== stored[index]) };
  }

  /** Agents that got equal names before each had one for programs keep the one loading gave them, also when another is renamed or deleted. */
  private async storeProgramNames(named: readonly Flow[]): Promise<void> {
    for (const { id, name, apiName, createdAt, updatedAt } of named) {
      const stored = await loadCollectionItem<Flow | null>(FLOWS_COLLECTION, id, null);
      if (stored && stored.name === name && !stored.apiName) {
        await saveCollectionItem(FLOWS_COLLECTION, id, { createdAt, updatedAt, ...stored, apiName });
      }
    }
  }

  /** Part of every save and delete, whose lock it runs in: afterwards the others no longer show who had the plain name. */
  private async keepProgramNames(): Promise<void> {
    try {
      await this.storeProgramNames((await this.cachedFlows()).newlyNamed);
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      log.warn('Could not save the names for programs of agents with equal names', error);
    }
  }

  /** Read authoritative backup data without tolerant listings, migration writes, or UI caches. */
  async loadFlowsForBackup(): Promise<Flow[]> {
    const legacy = await loadItemForBackup<unknown>(StorageKey.FLOWS, null);
    if (legacy !== null && !Array.isArray(legacy)) throw new Error('Invalid legacy flow collection');
    const entries = await listCollectionItemEntriesStrict<unknown>(FLOWS_COLLECTION);
    const flows = new Map<string, Flow>();
    for (const value of (legacy ?? []) as unknown[]) {
      const flow = canonicalizeFlow(value);
      assertSafeCollectionId(flow.id);
      flows.set(flow.id, flow);
    }
    for (const { id, item } of entries) {
      const flow = canonicalizeFlow(item);
      if (flow.id !== id) throw new Error('Flow identity does not match stored filename');
      flows.set(id, flow);
    }
    const visible: Flow[] = [];
    for (const flow of flows.values()) if (await this.ownerExists(flow)) visible.push(flow);
    return visible;
  }

  /** Find a flow by its name for programs: the authored name, or the one FLUJO gave it when that was taken. */
  async getFlowByName(name: string): Promise<Flow | null> {
    const flows = await this.loadFlows();
    return flows.find((flow) => flowApiName(flow) === name) ?? null;
  }

  /**
   * Explicit, idempotent #470 field migration. Originals are backed up once in
   * db/flow-behavior-rules-backups before atomic collection writes replace
   * legacy Flow records. Conflicting aliases are reported and never rewritten.
   */
  async migrateBehaviorRulesField(): Promise<FlowBehaviorRulesMigrationResult> {
    return withFlowMutationLock(() => this.migrateBehaviorRulesFieldWithinLock());
  }

  private async migrateBehaviorRulesFieldWithinLock(): Promise<FlowBehaviorRulesMigrationResult> {
    await ensureFlowsMigrated();
    const result: FlowBehaviorRulesMigrationResult = {
      migrated: 0,
      alreadyCanonical: 0,
      failed: 0,
      failedFlowIds: [],
    };
    const records = await listCollectionItemsWithStats<unknown>(FLOWS_COLLECTION);
    for (const { item } of records) {
      const raw = item as Record<string, unknown>;
      const flowId = typeof raw?.id === 'string' ? raw.id : '<unknown>';
      try {
        const canonical = canonicalizeFlow(item);
        if (!Object.prototype.hasOwnProperty.call(raw, 'permissionRules')) {
          result.alreadyCanonical += 1;
          continue;
        }
        assertSafeCollectionId(canonical.id);
        const existingBackup = await loadCollectionItem<unknown | null>(
          FLOW_BEHAVIOR_RULES_BACKUP_COLLECTION,
          canonical.id,
          null,
        );
        if (!existingBackup) {
          await saveCollectionItem(FLOW_BEHAVIOR_RULES_BACKUP_COLLECTION, canonical.id, {
            flowId: canonical.id,
            backedUpAt: Date.now(),
            flow: item,
          });
        }
        await saveCollectionItem(FLOWS_COLLECTION, canonical.id, canonical);
        result.migrated += 1;
      } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
        result.failed += 1;
        result.failedFlowIds.push(flowId);
        log.warn('Flow Behavior-rule migration skipped one record', { flowId });
      }
    }
    if (result.migrated > 0) {
      this.flowsCache = null;
      await this.invalidateExecutionCache();
    }
    return result;
  }

  /**
   * Get a specific flow by ID
   */
  async getFlow(flowId: string): Promise<Flow | null> {
    try {
      log.debug(`Getting flow by ID: ${flowId}`);

      // Cache hit first.
      const cached = this.flowsCache?.find(f => f.id === flowId) || null;
      if (cached && !cached.personaOwnership) {
        log.debug(`Flow ${flowId} found in cache`);
        return cached;
      }

      // Cache miss (or empty cache): read just this one file instead of the
      // whole collection. This is both cheaper than the old full re-read and
      // the safety net for the multi-instance case where another module
      // instance created the flow after this instance's cache was built (the
      // `Flow not found: <id>` scheduled-run failures).
      await ensureFlowsMigrated();
      let flow: Flow | null = null;
      try {
        const stored = await loadCollectionItem<Flow | null>(FLOWS_COLLECTION, flowId, null);
        flow = stored ? canonicalizeFlow(stored) : null;
      } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
        // Unsafe id or an unreadable file: treat as not found rather than throw.
        log.debug(`getFlow: could not load flow ${flowId}`, error);
        flow = null;
      }

      if (flow && !await this.ownerExists(flow)) return null;
      if (flow && cached?.apiName && !flow.apiName && cached.name === flow.name) flow.apiName = cached.apiName;

      // Refresh the shared cache entry, but only when a cache already exists —
      // never build a partial one-item cache that loadFlows would then trust.
      if (flow && this.flowsCache) {
        const cache = this.flowsCache;
        const idx = cache.findIndex(f => f.id === flow!.id);
        if (idx >= 0) cache[idx] = flow; else cache.push(flow);
        this.flowsCache = cache;
      }

      log.debug(`Flow ${flowId} ${flow ? 'found' : 'not found'}`);
      return flow;
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      log.error(`Failed to get flow ${flowId}`, error);
      return null;
    }
  }

  /**
   * Capture the current workspace Flow as one immutable, content-addressed
   * execution source. This deliberately bypasses the mutable cache and returns
   * the exact persisted definition and hash from a single authoritative read.
   */
  async readFlowExecutionSnapshot(flowId: string): Promise<FlowExecutionSnapshot | null> {
    try {
      assertSafeCollectionId(flowId);
      await ensureFlowsMigrated();
      const stored = await loadCollectionItem<Flow | null>(FLOWS_COLLECTION, flowId, null);
      const flow = stored ? canonicalizeFlow(stored) : null;
      if (!flow || flow.id !== flowId || !await this.ownerExists(flow)) return null;
      return createFlowExecutionSnapshot(getCurrentWorkspace(), flow);
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      log.debug(`readFlowExecutionSnapshot: could not capture flow ${flowId}`, error);
      return null;
    }
  }

  /**
   * Invalidate the execution engine's compiled-flow cache for a flow (or all
   * flows when no id is given). Uses a lazy import so this service does not
   * statically depend on the execution layer, which depends back on it.
   */
  private async invalidateExecutionCache(flowId?: string): Promise<void> {
    try {
      const { FlowExecutor } = await import('@/backend/execution/flow/FlowExecutor');
      FlowExecutor.clearFlowCache(flowId);
      log.debug(`Invalidated execution flow cache`, { flowId: flowId ?? 'all' });
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      log.warn('Failed to invalidate execution flow cache', error);
    }
  }

  /**
   * Save a flow (create new or update existing)
   */
  async saveFlow(flow: Flow, options: SaveFlowOptions = {}): Promise<FlowServiceResponse> {
    try {
      return await withWorkspaceMutation(() => withFlowMutationLock(() => this.saveFlowWithinMutation(flow, options)));
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      return { success: false, error: error instanceof Error ? error.message : 'Failed to save flow' };
    }
  }

  /**
   * Change one saved flow as it is in its file, under the same lock as every
   * save, so nothing saved in between is lost (#1555). `rewrite` gets a copy of
   * the stored flow. `found` is false when no such flow is saved.
   */
  async updateStoredFlow(
    flowId: string,
    rewrite: (flow: Flow) => Flow,
    options: Pick<SaveFlowOptions, 'keepsVersion'> = {},
  ): Promise<FlowServiceResponse & { found: boolean; before?: Flow; flow?: Flow }> {
    try {
      return await withWorkspaceMutation(() => withFlowMutationLock(async () => {
        await ensureFlowsMigrated();
        let stored: Flow | null = null;
        try {
          stored = await loadCollectionItem<Flow | null>(FLOWS_COLLECTION, flowId, null);
        } catch (error) {
          if (error instanceof BundledFlujoWorkloadError) throw error;
          log.debug(`updateStoredFlow: could not load flow ${flowId}`, error);
        }
        if (!stored) return { success: false, found: false };
        const before = canonicalizeFlow(stored);
        const next = rewrite(structuredClone(before));
        const result = await this.saveFlowWithinMutation(next, options);
        return { ...result, found: true, before, flow: next };
      }));
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      return { success: false, found: true, error: error instanceof Error ? error.message : 'Failed to save flow' };
    }
  }

  /**
   * Save the agents of a backup. Their names for programs are settled for all of them at once:
   * each gets back the one it had, whatever the order in the backup.
   */
  /** The flows as they are on disk now, after something else wrote them there. */
  async reloadFlows(): Promise<Flow[]> {
    this.flowsCache = null;
    await this.invalidateExecutionCache();
    return this.loadFlows();
  }

  async restoreFlows(flows: readonly Flow[]): Promise<FlowServiceResponse[]> {
    const restored = new Set(flows.map(flow => flow.id));
    const staying = (await this.loadFlows()).filter(flow => !restored.has(flow.id));
    const named = withApiNames([...staying, ...flows], flow => flow.name).slice(staying.length);
    const results: FlowServiceResponse[] = [];
    for (const flow of named) results.push(await this.saveFlow(flow));
    return results;
  }

  private async saveFlowWithinMutation(
    flow: Flow,
    options: SaveFlowOptions = {},
  ): Promise<FlowServiceResponse> {
    try {
      log.debug(`Saving flow: ${flow.id}`, { name: flow.name });
      const nameError = validateFlowDisplayName(flow.name);
      if (nameError) {
        throw new Error(`Invalid Flow display name (${nameError}).`);
      }
      const canonical = canonicalizeFlow(flow);
      delete (flow as Flow & { permissionRules?: unknown }).permissionRules;
      Object.assign(flow, canonical);
      flow.name = flow.name.normalize('NFC').trim();
      // Validate the id before it is used as a file name (path-traversal guard).
      assertSafeCollectionId(flow.id);
      await ensureFlowsMigrated();

      // mcpNodes/resourceNodes are compiled from attachment edges at runtime and
      // must never become persisted source-of-truth data. This also cleans legacy
      // files the next time they are saved.
      stripNonPersistedProperties(flow);

      // Version history: when this save OVERWRITES an existing flow, archive
      // the definition being replaced (skipping no-op saves). Best-effort —
      // a save must never fail because history could not be written.
      const previous = await readStoredFlow(flow.id);
      if (options.expectedUpdatedAt !== undefined && previous?.updatedAt !== options.expectedUpdatedAt) {
        throw new Error('Flow changed since inspection.');
      }
      if (previous && previous.personaOwnership?.personaId !== flow.personaOwnership?.personaId) {
        throw new Error('An existing Flow cannot change or remove its Persona owner. Create a distinct copy instead.');
      }
      if (flow.personaOwnership) {
        const { getPersona, getPersonaDeletionTombstone } = await import('@/backend/services/enduringAgents/store');
        const owner = flow.personaOwnership.personaId;
        if (await getPersonaDeletionTombstone(owner) || !await getPersona(owner)) {
          throw new Error('The Flow owner is missing or being deleted.');
        }
      }
      await this.keepProgramNames();
      flow.apiName = apiNameToStore(flow, await this.loadFlows(), item => item.name);
      if (!flow.apiName) delete flow.apiName;

      if (previous && versionedContent(previous) !== versionedContent(flow)
        && (await options.keepsVersion?.(previous) ?? true)) {
        await archiveFlowVersion(previous, await itemChangedBy('agent', flow.id));
      }

      // Stamp server-managed timestamps (#108) authoritatively, so a client
      // cannot forge them: createdAt is set once and preserved across saves;
      // updatedAt is refreshed on every write. Mutating `flow` in place means
      // the API routes (which return this object) hand the stamped values back
      // to the caller/cache.
      const now = Date.now();
      flow.createdAt = previous?.createdAt ?? flow.createdAt ?? now;
      flow.updatedAt = options.expectedUpdatedAt === undefined
        ? now
        : Math.max(now, (previous?.updatedAt ?? 0) + 1);

      // Write only this flow's file (no whole-collection rewrite).
      await saveCollectionItem(FLOWS_COLLECTION, flow.id, flow);

      // Patch the shared cache in place when it exists; leave it null otherwise
      // so the next loadFlows reads the full set from disk (never build a
      // partial cache here).
      const cache = this.flowsCache;
      if (cache) {
        const idx = cache.findIndex(f => f.id === flow.id);
        if (idx >= 0) cache[idx] = flow; else cache.push(flow);
        this.flowsCache = cache;
      }

      // Invalidate the execution engine's compiled-flow cache for this flow so
      // a subsequent run picks up the edit (renamed nodes/models, new edges,
      // etc.). Without this the engine keeps using the stale compiled flow until
      // the process restarts. Lazy import to avoid a static circular dependency
      // (FlowExecutor → PocketflowEngine → this flowService).
      await this.invalidateExecutionCache(flow.id);
      // The agents made for a new Persona belong to it, and so does the note about them.
      if (previous || !flow.personaOwnership) await noteItemSave('agent', { itemId: flow.id, name: flow.name, before: previous, after: flow });

      log.info(`Flow ${flow.id} saved successfully`);
      return { success: true };
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      log.error('Failed to save flow', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Failed to save flow' 
      };
    }
  }

  /**
   * Clone one canonical Flow into a distinct Persona-owned ordinary Flow.
   * Nested callable Flows remain referenced normally and are frozen by the
   * existing execution-snapshot closure when future Activities begin.
   */
  async cloneFlowForPersona(
    sourceFlowId: string,
    personaId: string,
    name?: string,
    options: {
      id?: string;
      groupId?: string;
      kind?: 'core' | 'role_behavior' | 'supplemental' | 'custom';
    } = {},
  ): Promise<{ success: boolean; flow?: Flow; error?: string }> {
    const source = await this.getFlow(sourceFlowId);
    if (!source) {
      return { success: false, error: `Flow "${sourceFlowId}" not found.` };
    }
    if (source.personaOwnership && source.personaOwnership.personaId !== personaId) {
      return { success: false, error: 'A Flow owned by another Persona cannot be copied.' };
    }

    const clone = JSON.parse(JSON.stringify(source)) as Flow;
    clone.id = options.id ?? uuidv4();
    clone.name = generatedFlowName(
      name?.trim() || `${source.name} Persona copy`,
      [],
      clone.id,
    );
    clone.favorite = undefined;
    clone.folder = options.groupId ? `Persona ${personaId}` : undefined;
    clone.createdAt = undefined;
    clone.updatedAt = undefined;
    clone.personaOwnership = {
      personaId,
      sourceFlowId: source.personaOwnership?.sourceFlowId ?? source.id,
      ...(options.groupId ? { groupId: options.groupId } : {}),
      kind: options.kind ?? 'custom',
    };
    const saved = await this.saveFlow(clone);
    return saved.success
      ? { success: true, flow: clone }
      : { success: false, error: saved.error || 'Failed to create Persona Flow copy.' };
  }

  /**
   * Rewrite persisted node bindings after an MCP server is renamed.
   *
   * MCP servers are currently identified by name, so every node stores the
   * server name directly in `properties.boundServer`. A config rename therefore
   * has to cascade through saved flows or those bindings become dangling. Clone
   * only affected flows/nodes so a failed save cannot mutate the shared cache
   * before persistence succeeds.
   */
  async migrateMcpServerReferences(
    oldName: string,
    newName: string,
  ): Promise<MigrateMcpServerReferencesResponse> {
    if (!oldName || !newName || oldName === newName) {
      return { success: true, migratedFlows: 0, migratedReferences: 0 };
    }

    const flows = await this.loadFlows();
    let migratedFlows = 0;
    let migratedReferences = 0;
    const failedFlowIds: string[] = [];

    for (const flow of flows) {
      let referencesInFlow = 0;
      const nodes = flow.nodes.map((node) => {
        const properties = node.data?.properties;
        if (!properties || properties.boundServer !== oldName) return node;

        referencesInFlow += 1;
        return {
          ...node,
          data: {
            ...node.data,
            properties: {
              ...properties,
              boundServer: newName,
            },
          },
        };
      });

      if (referencesInFlow === 0) continue;

      const result = await this.saveFlow({ ...flow, nodes });
      if (result.success) {
        migratedFlows += 1;
        migratedReferences += referencesInFlow;
      } else {
        failedFlowIds.push(flow.id);
        log.warn(
          `Failed to migrate MCP server references in flow ${flow.id}`,
          result.error,
        );
      }
    }

    if (failedFlowIds.length > 0) {
      return {
        success: false,
        error: `Failed to migrate MCP server references in ${failedFlowIds.length} flow(s)`,
        migratedFlows,
        migratedReferences,
        failedFlowIds,
      };
    }

    return { success: true, migratedFlows, migratedReferences };
  }

  /**
   * Persist a Process -> Subflow conversion as one compensated operation.
   * The child is written first so the parent never references a missing flow.
   * If the parent write fails (including after a partial write), restore the
   * captured parent and remove the new child before reporting failure.
   */
  async convertProcessToSubflow(
    parentDraft: Flow,
    childDraft: Flow,
    processNodeId: string,
    expectedUpdatedAt?: number,
  ): Promise<ConvertProcessToSubflowResponse> {
    const existing = await this.getFlow(parentDraft.id);
    if (!existing) {
      return { success: false, error: `Flow "${parentDraft.id}" not found` };
    }
    if (
      typeof expectedUpdatedAt === 'number' &&
      typeof existing.updatedAt === 'number' &&
      existing.updatedAt !== expectedUpdatedAt
    ) {
      return {
        success: false,
        conflict: true,
        error: 'The parent flow changed after this editor was opened. Reload it and build the conversion preview again.',
      };
    }

    const originalParent = JSON.parse(JSON.stringify(existing)) as Flow;
    const currentProcess = existing.nodes.find(node => node.id === processNodeId);
    const childProcess = childDraft.nodes.find(node => node.id === processNodeId);
    const replacement = parentDraft.nodes.find(node => node.id === processNodeId);
    const referencedChildId = replacement?.data?.properties?.subflowId;

    if (currentProcess && currentProcess.type !== 'process' && currentProcess.data?.type !== 'process') {
      return { success: false, error: 'The selected node is no longer a Process in the saved parent flow.' };
    }
    if (childProcess?.type !== 'process' && childProcess?.data?.type !== 'process') {
      return { success: false, error: 'The child draft does not contain the selected Process node.' };
    }
    if (
      (replacement?.type !== 'subflow' && replacement?.data?.type !== 'subflow') ||
      referencedChildId !== childDraft.id
    ) {
      return { success: false, error: 'The rewritten parent does not contain a valid Subflow replacement.' };
    }
    if (!childDraft.id || childDraft.id === existing.id || !childDraft.name?.trim()) {
      return { success: false, error: 'The child flow needs a distinct ID and a non-empty name.' };
    }
    if (await this.getFlow(childDraft.id)) {
      return { success: false, error: `A flow with child ID "${childDraft.id}" already exists.` };
    }

    // Clone caller-owned drafts because saveFlow intentionally stamps and
    // strips persistence-only fields in place.
    const childFlow = JSON.parse(JSON.stringify(childDraft)) as Flow;
    const parentFlow = JSON.parse(JSON.stringify({ ...parentDraft, id: existing.id })) as Flow;
    const childResult = await this.saveFlow(childFlow);
    if (!childResult.success) {
      return { success: false, error: childResult.error || 'Failed to save the child flow.' };
    }

    const parentResult = await this.saveFlow(parentFlow);
    if (parentResult.success) {
      return { success: true, parentFlow, childFlow };
    }

    const rollbackErrors: string[] = [];
    const childRollback = await this.deleteFlow(childFlow.id);
    if (!childRollback.success) {
      rollbackErrors.push(`child cleanup failed: ${childRollback.error || 'unknown error'}`);
    }
    const parentRollback = await this.saveFlow(originalParent);
    if (!parentRollback.success) {
      rollbackErrors.push(`parent restore failed: ${parentRollback.error || 'unknown error'}`);
    }
    const suffix = rollbackErrors.length > 0 ? ` Rollback warning: ${rollbackErrors.join('; ')}.` : '';
    return {
      success: false,
      error: `${parentResult.error || 'Failed to save the rewritten parent flow.'}${suffix}`,
    };
  }

  /**
   * Delete a flow by ID
   */
  async deleteFlow(flowId: string): Promise<FlowServiceResponse> {
    try {
      return await withWorkspaceMutation(() => withFlowMutationLock(() => this.deleteFlowWithinMutation(flowId)));
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      return { success: false, error: error instanceof Error ? error.message : 'Failed to delete flow' };
    }
  }

  /** Moves a flow to the trash as it is saved at this moment, or returns `null` when it is gone. Its versions stay for the trash. */
  async moveToTrash(flowId: string, parentId?: string): Promise<{ trashId: string; flow: Flow } | null> {
    return withWorkspaceMutation(() => withFlowMutationLock(async () => {
      const flow = await this.getFlow(flowId);
      if (!flow) return null;
      const trash = await putInTrash({ kind: 'flow', itemId: flowId, label: flow.name || flowId, payload: flow, parentId });
      let deleted: FlowServiceResponse | undefined;
      try {
        deleted = await this.deleteFlowWithinMutation(flowId, { keepVersions: true });
      } finally {
        if (!deleted?.success) await discardTrashItem(trash.id);
      }
      if (!deleted.success) throw new Error(deleted.error);
      return { trashId: trash.id, flow };
    }));
  }

  /** Brings a deleted flow back. A new one under the same id keeps it; the old one then gets its own. */
  async restoreFlow(deleted: Flow): Promise<string> {
    const taken = await this.getFlow(deleted.id);
    const flow = taken ? { ...deleted, id: uuidv4() } : deleted;
    const restored = await this.saveFlow(flow);
    if (!restored.success) throw new Error(restored.error);
    return flow.id;
  }

  /** The trash let go of a flow: its versions go too. */
  async forgetDeleted(flowId: string): Promise<void> {
    if (!await this.getFlow(flowId)) await wipeFlowVersions(flowId);
  }

  async inspectPersonaOwnedFlows(personaId: string) {
    return withFlowMutationLock(() => inspectPersonaOwnedFlowsWithinLock(personaId));
  }

  async deletePersonaOwnedFlows(personaId: string): Promise<void> {
    await withFlowMutationLock(async () => {
      const { getPersonaDeletionTombstone } = await import('@/backend/services/enduringAgents/store');
      if (!await getPersonaDeletionTombstone(personaId)) throw new Error('Owned Flow erasure requires a durable Persona deletion intent.');
      const inspection = await inspectPersonaOwnedFlowsWithinLock(personaId);
      try {
        await erasePersonaOwnedFlowFilesWithinLock(inspection);
        await forgetMachineChanges('agent', inspection.flowIds);
      }
      finally {
        // Drop even partially erased records; a failed deletion remains retryable.
        this.flowsCache = null;
        await this.invalidateExecutionCache();
      }
    });
  }

  private async deleteFlowWithinMutation(
    flowId: string,
    { keepVersions = false }: { keepVersions?: boolean } = {},
  ): Promise<FlowServiceResponse> {
    try {
      log.debug(`Deleting flow: ${flowId}`);
      await ensureFlowsMigrated();
      const previous = await readStoredFlow(flowId);
      await this.keepProgramNames();

      // Remove only this flow's file.
      await deleteCollectionItem(FLOWS_COLLECTION, flowId);

      // Drop it from the shared cache when one exists.
      const cache = this.flowsCache;
      if (cache) {
        this.flowsCache = cache.filter(flow => flow.id !== flowId);
      }

      // Drop any compiled copy of the deleted flow from the execution engine.
      await this.invalidateExecutionCache(flowId);

      // A deleted flow's version history goes with it (best-effort).
      if (!keepVersions) await wipeFlowVersions(flowId);
      if (previous) await noteItemSave('agent', { itemId: flowId, name: previous.name, before: previous, after: null });

      log.info(`Flow ${flowId} deleted successfully`);
      return { success: true };
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      log.error(`Failed to delete flow: ${flowId}`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete flow'
      };
    }
  }

  /** Archived (superseded) versions of a flow, newest first. */
  async listFlowVersions(flowId: string): Promise<FlowVersionSummary[]> {
    const summaries = await listFlowVersions(flowId);
    const readable = await Promise.all(summaries.map(async (summary) => (
      await this.getFlowVersion(flowId, summary.versionId) ? summary : null
    )));
    return readable.filter((summary): summary is FlowVersionSummary => summary !== null);
  }

  /** One archived version with its full definition, or null. */
  async getFlowVersion(flowId: string, versionId: string): Promise<FlowVersionRecord | null> {
    const record = await getFlowVersion(flowId, versionId);
    return record && await this.ownerExists(record.flow) ? record : null;
  }

  /** The agent as it was at `time`: the first version replaced after it, or today's agent. */
  async getFlowAsOf(flowId: string, time: number): Promise<Flow | null> {
    const replaced = (await listFlowVersions(flowId)).filter(version => version.savedAt > time).at(-1);
    const record = replaced && await this.getFlowVersion(flowId, replaced.versionId);
    return record ? record.flow : this.getFlow(flowId);
  }

  /**
   * Restore an archived version as the flow's current definition. Goes through
   * saveFlow, so the definition being reverted AWAY from is archived first —
   * a revert is itself reversible.
   */
  async revertFlow(flowId: string, versionId: string): Promise<FlowServiceResponse> {
    const record = await getFlowVersion(flowId, versionId);
    if (!record) {
      return { success: false, error: `No version "${versionId}" of flow ${flowId}` };
    }
    // The id is pinned to the live flow id (defensive — records store it too).
    return this.saveFlow({ ...record.flow, id: flowId });
  }

  /**
   * Create a new flow with a default Start node
   */
  createNewFlow(name: string = 'NewFlow'): Flow {
    log.debug(`Creating new flow: ${name}`);
    // Create a Start node
    const startNode: FlowNode = {
      id: uuidv4(),
      type: 'start',
      position: { x: 250, y: 150 },
      data: { 
        label: 'Start Node', 
        type: 'start',
        properties: {
          promptTemplate: ''
        }
      }
    };
    
    // Create and return the new flow. createdAt/updatedAt are sensible defaults
    // for the in-memory draft; saveFlow re-stamps them authoritatively (#108).
    const now = Date.now();
    const flow = {
      id: uuidv4(),
      name,
      createdAt: now,
      updatedAt: now,
      nodes: [startNode],
      edges: [],
    };
    
    log.info(`New flow created with ID: ${flow.id}`, { name });
    return flow;
  }

  /**
   * Create a history entry for undo/redo functionality
   */
  createHistoryEntry(nodes: FlowNode[], edges: Edge[]): HistoryEntry {
    log.debug('Creating history entry', { nodeCount: nodes.length, edgeCount: edges.length });
    return {
      nodes: [...nodes],
      edges: [...edges]
    };
  }

  /**
   * Generate sample flow data for testing
   */
  generateSampleFlow(name: string = 'Sample Flow'): Flow {
    log.debug(`Generating sample flow: ${name}`);
    const sampleNodes: FlowNode[] = [
      {
        id: '1',
        type: 'start',
        position: { x: 250, y: 50 },
        data: { 
          label: 'Start Node', 
          type: 'start',
          properties: {
            prompt: 'Enter your query here',
            systemMessage: 'You are a helpful assistant',
            temperature: 0.0
          }
        }
      },
      {
        id: '2',
        type: 'process',
        position: { x: 250, y: 200 },
        data: { 
          label: 'Process Node', 
          type: 'process',
          properties: {
            operation: 'transform',
            enabled: true
          }
        }
      },
      {
        id: '3',
        type: 'finish',
        position: { x: 250, y: 350 },
        data: { 
          label: 'Finish Node', 
          type: 'finish',
          properties: {
            format: 'json',
            template: '{ "result": {{data}} }'
          }
        }
      },
      {
        id: '4',
        type: 'mcp',
        position: { x: 450, y: 200 },
        data: { 
          label: 'MCP Node', 
          type: 'mcp',
          properties: {
            channels: 2,
            mode: 'parallel'
          }
        }
      }
    ];
    
    const sampleEdges: Edge[] = [
      {
        id: 'e1-2',
        source: '1',
        target: '2',
        type: 'custom'
      },
      {
        id: 'e2-3',
        source: '2',
        target: '3',
        type: 'custom'
      }
    ];
    
    const flow = {
      id: uuidv4(),
      name,
      nodes: sampleNodes,
      edges: sampleEdges,
    };
    
    log.info(`Sample flow generated with ID: ${flow.id}`, { name });
    return flow;
  }

  /**
   * List all flows
   */
  async listFlows(): Promise<FlowListResponse> {
    log.debug('listFlows: Entering method');
    try {
      const flows = await this.loadFlows();
      return { success: true, flows };
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      log.warn('listFlows: Failed to list flows:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list flows'
      };
    }
  }
}

// Export a singleton instance of the service
export const flowService = new FlowService();
