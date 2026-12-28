import { mcpService } from '@/backend/services/mcp';
import { appCalled, currentServerName } from '@/backend/services/mcp/appNames';
import { modelService } from '@/backend/services/model';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { KeptSettings } from '@/shared/types/package/install';
import { runInWriteChain } from '@/utils/storage/backend';
import type { PackageInstallRecord } from './installPackage';
import { changeInstallRecords } from './installRecords';
import { has, partKey, settingAt, withSettings, type KeptChange, type Settings } from './keepChanges';
import type { Refusal } from '@/shared/refusal';

type Part = Pick<KeptSettings, 'type' | 'id'>;
type Whose = 'package' | 'mine';
type Answer = Partial<Refusal> & { keyNeeded?: string };
type Place = { read: () => Promise<object | undefined>; save: (settings: Settings, now: Settings) => Promise<unknown> };

function placeOf({ type, id }: Part): Place {
  if (type === 'model') {
    return {
      read: async () => (await modelService.loadModels()).find((model) => model.id === id),
      save: (settings) => modelService.changeModel(id, settings),
    };
  }
  if (type === 'plannedExecution') {
    return {
      read: async () => await getSchedulerService().get(id) ?? undefined,
      save: (settings) => getSchedulerService().update(id, settings),
    };
  }
  return {
    read: async () => {
      const configs = await mcpService.loadServerConfigs();
      return Array.isArray(configs) ? appCalled(configs, id) : undefined;
    },
    save: (settings, { headers }) => mcpService.updateServerConfig(id, { ...(headers ? { headers } : {}), ...settings } as Partial<MCPServerConfig>),
  };
}

/** Writes down what the person has now, before the package's comes in its place. What was written down before a try that broke off stays. */
function rememberMine(change: KeptChange, now: Settings): void {
  for (const field of change.fields) {
    const mine = settingAt(now, field.path);
    if (!field.mine || !has(mine, field.package)) field.mine = { value: mine };
  }
  if (now.ApiKey) change.key = now.ApiKey;
}

function valuesOf(change: KeptChange, whose: Whose, now: Settings): Settings {
  const values = change.fields.flatMap(({ path, package: packaged, mine }) => (
    whose === 'package' ? [{ path, value: packaged }] : mine ? [{ path, value: mine.value }] : []));
  return { ...withSettings(now, values), ...(whose === 'mine' && change.key ? { ApiKey: change.key } : {}) };
}

/** Which version the package has here follows from whether its apps still are those of the version before. */
function noteVersion(record: PackageInstallRecord, change: KeptChange, key: string, whose: Whose, taken: Settings): void {
  if (whose === 'package' && change.oldApp) {
    const packaged = record.packaged?.[key];
    change.before = { version: record.version, ...(packaged ? { packaged } : {}) };
    delete change.oldApp;
    record.packaged = { ...record.packaged, [key]: { ...packaged, ...taken } };
    const isBehind = Object.values(record.kept ?? {}).some(({ oldApp }) => oldApp) || record.summary.servers.some((server) => server.error);
    if (!isBehind && record.summary.package) record.version = record.summary.package.version;
  } else if (whose === 'mine' && change.before) {
    const { version, packaged } = change.before;
    delete change.before;
    change.oldApp = true;
    record.version = version;
    record.packaged = { ...record.packaged };
    if (packaged) record.packaged[key] = packaged;
    else delete record.packaged[key];
  }
}

/**
 * After an update left a setting as the person had it: takes the one of the package
 * instead, or gives the person's back. Answers why it did not work, and where the
 * key belongs that stayed behind.
 */
export async function takePackageChange(packageName: string, part: Part, whose: Whose): Promise<Answer & { found: boolean }> {
  const resolved = part.type === 'server' ? { ...part, id: await currentServerName(part.id) } : part;
  const key = partKey(resolved);
  return runInWriteChain(`package-change:${packageName}:${key}`, async () => {
    const { read, save } = placeOf(resolved);
    const now = await read() as Settings | undefined;
    const actualKey = resolved.type === 'server' && typeof now?.name === 'string'
      ? partKey({ type: 'server', id: now.name })
      : key;
    const change = now && await changeInstallRecords((records) => {
      const kept = records[packageName]?.kept?.[actualKey];
      if (kept && whose === 'package') rememberMine(kept, now);
      return kept;
    });
    if (!change) return { found: false };

    const values = valuesOf(change, whose, now);
    if (Object.keys(values).length === 0) return { found: true };
    const { error, code, values: names, keyNeeded, model } = await save(values, now) as Answer & { model?: { ApiKey?: string } } | undefined ?? {};
    if (error) return { found: true, error, code, values: names };

    await changeInstallRecords((records) => {
      const record = records[packageName];
      const kept = record?.kept?.[actualKey];
      if (!kept) return;
      if (model?.ApiKey === kept.key) delete kept.key;
      noteVersion(record, kept, actualKey, whose, values);
    });
    return { found: true, ...(keyNeeded ? { keyNeeded } : {}) };
  });
}
