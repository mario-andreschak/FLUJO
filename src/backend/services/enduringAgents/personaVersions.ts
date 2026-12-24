import { actorOf, currentSharedEditor } from '@/backend/services/sharedItems/guard';
import {
  getHistoryEntry,
  listHistory,
  loadHistoryPage,
  recordHistory,
  removeHistory,
  type HistoryEntry,
} from '@/backend/services/sharedItems/history';
import {
  PERSONA_TASK_VERSION_FIELDS,
  PERSONA_VERSION_FIELDS,
  type Persona,
  type PersonaAppGrant,
  type PersonaCompositionPreferences,
  type PersonaVersion,
  type PersonaVersionPage,
  type PersonaWorkItem,
} from '@/shared/types/enduringAgent';
import { isSame } from '@/shared/utils/mergeChanges';

/**
 * What a person changed on an agent with memory or on one of its tasks stays readable: before every change the
 * state until then is kept, so the newest change can count at once and nothing anybody wrote is lost.
 */
type Fields = Record<string, unknown>;
type VersionedKind = 'persona' | 'persona-task';
interface Snapshot { before: Fields; changed: string[] }

const TEXT_FIELDS = new Set(['name', 'mission', 'title', 'description', 'nextAction', 'successCriteria']);

function versionedSettings({ composition, ...persona }: Persona): Fields {
  const values: Fields = { ...composition, ...persona };
  return Object.fromEntries(PERSONA_VERSION_FIELDS.map((field) => [field, values[field]]));
}

function versionedTask(task: PersonaWorkItem): Fields {
  const { goal } = task;
  const values: Fields = {
    ...task,
    successCriteria: goal?.successCriteria,
    goalPlan: goal && {
      completionPolicy: goal.completionPolicy,
      continuationIntervalMs: goal.continuationIntervalMs,
      maxConsecutiveFailures: goal.maxConsecutiveFailures,
      maxRoundsPerDay: goal.maxRoundsPerDay,
      maxRounds: goal.maxRounds,
    },
  };
  return Object.fromEntries(PERSONA_TASK_VERSION_FIELDS.map((field) => [field, values[field]]));
}

/** Somebody went on typing: the older text is still there in the newer one. */
function onlyWroteOn(before: unknown, after: unknown): boolean {
  if (before === undefined) return true;
  if (typeof before !== 'string' || typeof after !== 'string' || after.length <= before.length) return false;
  let start = 0;
  while (start < before.length && before[start] === after[start]) start += 1;
  return after.endsWith(before.slice(start));
}

async function keepBefore(
  kind: VersionedKind,
  itemId: string,
  before: { at: number; fields: Fields },
  after: { at: number; fields: Fields },
): Promise<void> {
  const changed = Object.keys(before.fields).filter((field) => (
    !isSame(before.fields[field], after.fields[field])
    && !(TEXT_FIELDS.has(field) && onlyWroteOn(before.fields[field], after.fields[field]))
  ));
  if (changed.length === 0) return;
  const editor = await currentSharedEditor().catch(() => null);
  await recordHistory({
    kind,
    itemId,
    action: 'saved',
    actor: editor ? actorOf(editor) : { userId: null, name: '' },
    revision: String(after.at),
    previousRevision: String(before.at),
    snapshot: { before: before.fields, changed } satisfies Snapshot,
  });
}

export function keepPersonaVersion(before: Persona, after: Persona): Promise<void> {
  return keepBefore(
    'persona',
    after.id,
    { at: before.updatedAt, fields: versionedSettings(before) },
    { at: after.updatedAt, fields: versionedSettings(after) },
  );
}

/** What an app of the agent was allowed to do. */
export type AppChoice = Pick<PersonaAppGrant, 'mcpServerName' | 'enabledTools' | 'toolParameterPresets'>;
export const appChoiceOf = ({ mcpServerName, enabledTools, toolParameterPresets }: AppChoice): AppChoice => (
  { mcpServerName, enabledTools, toolParameterPresets }
);

export function keepAppVersion(persona: Persona, before: PersonaAppGrant, after: PersonaAppGrant): Promise<void> {
  const settings = versionedSettings(persona);
  return keepBefore(
    'persona',
    persona.id,
    { at: Math.max(persona.updatedAt, before.updatedAt), fields: { ...settings, apps: [appChoiceOf(before)] } },
    { at: after.updatedAt, fields: { ...settings, apps: [appChoiceOf(after)] } },
  );
}

export function keepTaskVersion(before: PersonaWorkItem, after: PersonaWorkItem): Promise<void> {
  return keepBefore(
    'persona-task',
    after.id,
    { at: before.updatedAt, fields: versionedTask(before) },
    { at: after.updatedAt, fields: versionedTask(after) },
  );
}

/** What the agent was made of at that time, to tell apart what a window changed and what it only still showed. */
export async function compositionAt(persona: Persona, at: number | undefined): Promise<PersonaCompositionPreferences> {
  const current = persona.composition ?? {};
  if (at === undefined || at >= persona.updatedAt) return current;
  const next = (await listHistory('persona', persona.id)).find(({ revision }) => Number(revision) > at);
  if (!next) return current;
  const { coreBinding, behaviors } = (next.snapshot as Snapshot).before as PersonaCompositionPreferences;
  return { ...current, coreBinding, behaviors };
}

function textOf(field: string, value: unknown): string | undefined {
  if (field === 'apps') return (value as AppChoice[]).map(({ mcpServerName }) => mcpServerName).join(', ');
  if (field === 'behaviors') return (value as PersonaCompositionPreferences['behaviors'])?.map(({ name }) => name).join(', ');
  return TEXT_FIELDS.has(field) ? value as string | undefined : undefined;
}

function versionOf({ entryId, at, actor, snapshot }: HistoryEntry): PersonaVersion {
  const { before, changed } = snapshot as Snapshot;
  return {
    id: entryId,
    changedAt: at,
    ...(actor.name ? { changedBy: actor.name } : {}),
    fields: changed.map((field) => ({
      field: field as PersonaVersion['fields'][number]['field'],
      text: textOf(field, before[field]),
    })),
  };
}

export async function listVersions(kind: VersionedKind, itemId: string, before?: number): Promise<PersonaVersionPage> {
  const { entries, older } = await loadHistoryPage(kind, itemId, before);
  return { versions: entries.map(versionOf).reverse(), older };
}

/** What that change replaced, by field; null when there is no such version. */
export async function replacedBy(kind: VersionedKind, itemId: string, versionId: string): Promise<Fields | null> {
  const entry = await getHistoryEntry(kind, itemId, versionId);
  if (!entry) return null;
  const { before, changed } = entry.snapshot as Snapshot;
  return Object.fromEntries(changed.map((field) => [field, before[field]]));
}

export function forgetVersions(kind: VersionedKind, itemId: string): Promise<void> {
  return removeHistory(kind, itemId);
}
