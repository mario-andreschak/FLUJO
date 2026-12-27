import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import type { Model } from '@/shared/types/model';
import type { FleetRemoveKind, MachineChangeDetail, MachineChangeValue } from '@/shared/types/fleet';
import { personaSettings, type PersonaSettings } from '@/backend/services/enduringAgents/personaChangeNotes';
import { restorePersonaSettings } from '@/backend/services/enduringAgents/personaAdmin';
import { deletePersona, previewPersonaDeletion } from '@/backend/services/enduringAgents/personaDeletion';
import { readPersonaApps, type PersonaApps } from '@/backend/services/enduringAgents/personaCopy';
import { getPersona, listMemoryItems } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import { historySnapshot, maskSecretsDeep, MCP_SIGN_IN_FIELDS } from '@/backend/services/sharedItems/secrets';
import { bringBackFiles, changedFiles, differencesOf } from '@/backend/services/earlierFiles/changedFiles';
import { discardTrashItem, readTrashItems } from '@/backend/services/trash';
import { refusal, refusalOf } from '@/shared/refusal';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { StorageKey } from '@/shared/types/storage';
import { nameOfStep } from '@/shared/utils/flowDifference';
import { isNote } from '@/shared/utils/flowPlaces';
import { isRecord } from '@/shared/utils/records';
import { withoutAddedConditions } from '@/utils/shared/handoffPrompt';
import { clearItem, loadItem, saveItem } from '@/utils/storage/backend';
import { deleteItem } from './deleteItem';
import { FleetError, sentenceOf } from './errors';
import {
  contentOf, filesOfMachines, forgetMachineChanges, getMachineChange, machineChangeRevision, machineChangeView, settingContent, settleFiles, type MachineChange, type PersonaParts,
} from './machineChanges';

/** Showing and taking back what the work of linked machines changed here (#1926). */

/** Where a step is drawn, and what only FLUJO reads. */
const NOT_SHOWN: ReadonlySet<string> = new Set([
  'id', 'position', 'positionAbsolute', 'measured', 'width', 'height', 'selected', 'dragging', 'schemaVersion', 'metadata',
]);
const isShown = (key: string) => !NOT_SHOWN.has(key) && !isNote(key);

const LIVE_MEMORY: ReadonlySet<MemoryItem['status']> = new Set(['active', 'candidate']);

type Leaf = { value: unknown; shown: string };

function gone(): FleetError {
  return FleetError.of('INVALID_REQUEST', 'This change is no longer in the list.', {
    action: 'Look at the list again: it was kept, taken back or saved over.', refusal: { code: 'machine-change-gone' },
  });
}

async function mcpConfigs(): Promise<MCPServerConfig[]> {
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw FleetError.of('INTERNAL', 'The apps could not be read right now.', { detail: configs.error, action: 'Try again in a moment.' });
  return configs;
}

async function currentItem(change: MachineChange): Promise<object | null> {
  switch (change.kind) {
    case 'agent': return flowService.getFlow(change.itemId);
    case 'model': return (await modelService.loadModels()).find(model => model.id === change.itemId) ?? null;
    case 'app': return (await mcpConfigs()).find(config => config.name === change.itemId) ?? null;
    case 'persona': {
      const persona = await getPersona(change.itemId);
      return persona && personaSettings(persona);
    }
    case 'setting': return settingContent(await loadItem<unknown>(change.itemId as StorageKey, null));
    case 'files': return null;
  }
}

function textOf(value: unknown, names: ReadonlyMap<string, string>): string {
  if (typeof value === 'string') return names.get(value) ?? value;
  if (Array.isArray(value) && isPlainList(value)) return value.map(item => textOf(item, names)).join('\n');
  return JSON.stringify(value, null, 2);
}

const isPlainList = (value: unknown) => Array.isArray(value) && value.every(item => !isRecord(item));

/** Every single value of `value` by its path, a list of words as one; `masked` is the same value without secrets. */
function leaves(value: unknown, masked: unknown, names: ReadonlyMap<string, string>, path = '', out = new Map<string, Leaf>()): Map<string, Leaf> {
  if (isRecord(value) && !isPlainList(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || item === null || !isShown(key)) continue;
      leaves(item, isRecord(masked) ? masked[key] : MASKED_API_KEY, names, path ? `${path}.${key}` : key, out);
    }
  } else if (value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0)) {
    out.set(path, { value, shown: textOf(masked ?? MASKED_API_KEY, names) });
  }
  return out;
}

function differences(before: Map<string, Leaf>, after: Map<string, Leaf>, step?: string): MachineChangeValue[] {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter(field => !isDeepStrictEqual(before.get(field)?.value, after.get(field)?.value))
    .map(field => ({
      ...(step ? { step } : {}), field, before: before.get(field)?.shown ?? null, after: after.get(field)?.shown ?? null,
    }));
}

type Step = Flow['nodes'][number];

const stepName = (node: Step) => nameOfStep(node) || node.id;

/** Each step beside itself before the change. An agent written anew has new ids, so its steps are found by kind and name. */
function stepPairs(before: readonly Step[], after: readonly Step[]): Array<[Step | undefined, Step | undefined]> {
  const left = new Set(before);
  const take = (same: (node: Step) => boolean) => {
    const found = [...left].find(same);
    if (found) left.delete(found);
    return found;
  };
  const byId = new Map(after.map(now => [now, take(old => old.id === now.id)]));
  const pairs = after.map((now): [Step | undefined, Step] =>
    [byId.get(now) ?? take(old => old.type === now.type && stepName(old) === stepName(now)), now]);
  return [...pairs, ...[...left].map((old): [Step, undefined] => [old, undefined])];
}

function connections(flow: Flow | null): string {
  const names = new Map(flow?.nodes.map(node => [node.id, stepName(node)]));
  return (flow?.edges ?? []).map(edge => `${names.get(edge.source) ?? edge.source} → ${names.get(edge.target) ?? edge.target}`).sort().join('\n');
}

function agentValues(saved: Flow | null, now: Flow | null, names: ReadonlyMap<string, string>): MachineChangeValue[] {
  const [before, after] = [saved, now].map(flow => flow && withoutAddedConditions(flow));
  const rest = (flow: Flow | null) => {
    if (!flow) return new Map<string, Leaf>();
    const { nodes: _nodes, edges: _edges, ...others } = contentOf(flow);
    return leaves(others, maskSecretsDeep(others), names);
  };
  const values = differences(rest(before), rest(after));
  for (const [old, now] of stepPairs(before?.nodes ?? [], after?.nodes ?? [])) {
    const step = stepName((now ?? old)!);
    if (!old || !now) values.push({ step, field: 'step', before: old ? step : null, after: now ? step : null });
    else values.push(...differences(...[old, now].map(node => leaves(node.data, maskSecretsDeep(node.data), names)) as [Map<string, Leaf>, Map<string, Leaf>], step));
  }
  const [linesBefore, linesAfter] = [connections(before), connections(after)];
  if (linesBefore !== linesAfter) values.push({ field: 'connections', before: linesBefore || null, after: linesAfter || null });
  return values;
}

async function itemNames(): Promise<Map<string, string>> {
  const [models, flows] = await Promise.all([modelService.loadModels(), flowService.loadFlows()]);
  return new Map([...models.map(model => [model.id, model.displayName || model.name] as const), ...flows.map(flow => [flow.id, flow.name] as const)]);
}

/** Every value in which two states of an agent differ, named as a person knows it and without keys. */
export async function agentDifferences(before: Flow, after: Flow): Promise<MachineChangeValue[]> {
  return agentValues(before, after, await itemNames());
}

async function itemValues(change: MachineChange): Promise<MachineChangeValue[]> {
  const names = await itemNames();
  if (change.kind === 'persona') for (const { id, content } of await listMemoryItems(change.itemId)) names.set(id, content);
  const after = await currentItem(change);
  if (change.kind === 'agent') return agentValues(change.before as Flow | null, after as Flow | null, names);
  const read = (item: unknown) => {
    if (!isRecord(item)) return new Map<string, Leaf>();
    const content = contentOf(item);
    return leaves(content, change.kind === 'app' ? historySnapshot('mcp-server', content) : maskSecretsDeep(content), names);
  };
  return [...differences(read(change.before), read(after)), ...(change.parts ? await partValues(change.itemId, change.parts) : [])];
}

/** The apps an agent with memory may use and what it remembers, before and now. */
async function partValues(personaId: string, { apps, memories }: PersonaParts): Promise<MachineChangeValue[]> {
  const [allowed, now] = await Promise.all([readPersonaApps(personaId), listMemoryItems(personaId)]);
  const list = (of: PersonaApps) => of.map(({ name, enabledTools }) => enabledTools ? `${name}: ${enabledTools.join(', ')}` : name).join('\n') || null;
  const remembered = (memory: MemoryItem | null | undefined) => memory && LIVE_MEMORY.has(memory.status) ? memory.content : null;
  return [
    { field: 'apps', before: list(apps ?? allowed), after: list(allowed) },
    ...Object.entries(memories).map(([id, { was }]) => (
      { field: `memory.${id}`, before: remembered(was), after: remembered(now.find(memory => memory.id === id)) })),
  ].filter(({ before, after }) => before !== after);
}

/** The files that are different, with everything the work of the other machine has done until now. */
async function filesNow(change: MachineChange): Promise<Pick<MachineChangeDetail, 'files' | 'goesOn'>> {
  const selection = await filesOfMachines(change);
  const { files, goesOn } = await changedFiles(selection);
  const shown = files.filter(({ path }) => !change.left || change.left.includes(path));
  const differences = await differencesOf(selection, shown.map(({ path }) => path));
  return {
    files: shown.map(file => ({
      ...file, shown: path.relative(change.itemId, file.path), ...(file.from ? { from: path.relative(change.itemId, file.from) } : {}), ...differences.get(file.path),
    })),
    goesOn,
  };
}

/** One change with what differs between now and before it. */
export async function describeMachineChange(id: string): Promise<MachineChangeDetail> {
  const change = await getMachineChange(id);
  if (!change) throw gone();
  const view = await machineChangeView(change);
  if (change.kind !== 'files') return { ...view, values: await itemValues(change), canUndo: true };
  const now = await filesNow(change);
  return { ...view, ...now, values: [], canUndo: now.files!.some(({ canComeBack, isUnsure }) => canComeBack && !isUnsure) };
}

function refused(what: string, failure: unknown): FleetError {
  return FleetError.of('INVALID_REQUEST', `${what} could not be put back. ${refusalOf(failure).error}`, {
    action: 'Nothing else was changed. Fix what the message names, then try again.', refusal: { code: 'machine-change-stays' }, ...sentenceOf(failure),
  });
}

async function undoCreation(kind: FleetRemoveKind, change: MachineChange, what: string): Promise<void> {
  const outcome = await deleteItem(kind, change.itemId);
  if (!outcome.deleted) throw refused(`${what} "${change.name}"`, outcome.refusal);
}

/** `before` as an update of `current`: values the change added are taken out again. */
function replacing<T extends object>(before: T, current: object): T {
  return { ...Object.fromEntries(Object.keys(current).map(key => [key, undefined])), ...before };
}

async function undoAgent(change: MachineChange): Promise<void> {
  if (change.before === null) return undoCreation('flow', change, 'The agent');
  const saved = await flowService.saveFlow(structuredClone(change.before as Flow));
  if (!saved.success) throw refused(`The agent "${change.name}"`, saved);
}

async function undoModel(change: MachineChange): Promise<void> {
  if (change.before === null) return undoCreation('model', change, 'The AI model');
  const current = await currentItem(change);
  const before = change.before as Model;
  const saved = await (current
    ? modelService.updateModel(replacing(before, current), { withDeletedMembers: true })
    : modelService.addModel(before, { withDeletedMembers: true }));
  if (!saved.success) throw refused(`The AI model "${change.name}"`, saved);
}

async function undoApp(change: MachineChange): Promise<void> {
  if (change.before === null) return undoCreation('mcp-server', change, 'The app');
  const current = await currentItem(change) as (MCPServerConfig & { serverUrl?: string; headers?: object }) | null;
  const before = change.before as MCPServerConfig & { serverUrl?: string; headers?: object };
  const update = current ? replacing(before, current) : { ...before };
  if (current?.headers && !before.headers) update.headers = {};
  // A sign-in renews itself, so the one stored now is the one that works for the same address.
  if (current && current.serverUrl === before.serverUrl) for (const field of MCP_SIGN_IN_FIELDS) delete (update as Record<string, unknown>)[field];
  const saved = await mcpService.updateServerConfig(current ? change.itemId : before.name, update, { add: !current });
  if ('error' in saved) throw refused(`The app "${change.name}"`, saved);
}

async function undoPersona(change: MachineChange): Promise<void> {
  if (change.before === null) {
    if (!await getPersona(change.itemId)) return;
    const { previewToken } = await previewPersonaDeletion(change.itemId);
    await deletePersona(change.itemId, { previewToken, archivePolicy: 'anonymize', confirmation: 'DELETE' });
    return;
  }
  try {
    await restorePersonaSettings(change.itemId, change.before as PersonaSettings, change.parts);
  } catch (error) {
    throw refused(`"${change.name}"`, error);
  }
}

async function undoSetting(change: MachineChange): Promise<void> {
  const key = change.itemId as StorageKey;
  if (change.before === null) await clearItem(key);
  else await saveItem(key, (change.before as { value: unknown }).value);
}

async function undoFiles(change: MachineChange): Promise<string[]> {
  const { files } = await bringBackFiles(await filesOfMachines(change), { paths: change.left, call: { machine: change.by.at(-1)?.machineId } });
  if (files.every(({ outcome }) => outcome === 'notKept')) {
    throw refused(`The files in "${change.name}"`, refusal('machine-change-files-gone', 'Their state before the change is no longer stored.'));
  }
  const left = files.filter(({ outcome }) => outcome === 'held').map(({ path: file }) => file);
  await settleFiles(change, left);
  return left.map(file => path.relative(change.itemId, file));
}

const settle = (change: MachineChange) => forgetMachineChanges(change.kind, [change.itemId]);

const TRASH_KINDS: Partial<Record<MachineChange['kind'], FleetRemoveKind>> = { agent: 'flow', model: 'model', app: 'mcp-server' };

/** What is back is no longer in the trash, where restoring it again would make a second one. */
async function leaveTrash({ kind, itemId }: MachineChange): Promise<void> {
  const [newest] = await readTrashItems({ kind: TRASH_KINDS[kind], itemId });
  if (newest) await discardTrashItem(newest.id);
}

/**
 * Puts the item back to how it was before the first change; saving it settles the change. Returns the files that could
 * not be put back: the change goes on with only these, so another try leaves the others alone. What has changed since
 * somebody last looked at the change was never shown, so it stays and becomes a change of its own.
 */
export async function undoMachineChange(id: string, revision?: string): Promise<string[] | null> {
  const change = await getMachineChange(id);
  if (!change) throw gone();
  if (revision !== undefined && machineChangeRevision(change) !== revision) return null;
  switch (change.kind) {
    case 'agent': await undoAgent(change); break;
    case 'model': await undoModel(change); break;
    case 'app': await undoApp(change); break;
    case 'persona': await undoPersona(change); break;
    case 'files': return undoFiles(change);
    case 'setting': await undoSetting(change); break;
  }
  if (change.deleted) await leaveTrash(change);
  await settle(change);
  return [];
}

/** The person looked at the change and leaves it as it is. */
export async function keepMachineChange(id: string, revision?: string): Promise<boolean> {
  const change = await getMachineChange(id);
  if (!change) return true;
  if (revision !== undefined && machineChangeRevision(change) !== revision) return false;
  await settle(change);
  return true;
}
