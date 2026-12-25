import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { KeptSettings } from '@/shared/types/package/install';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import type { PackageInstallsFile } from './installPackage';
import { partKey, settingAt, withSettings, type Settings } from './keepChanges';

type Part = Pick<KeptSettings, 'type' | 'id'>;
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
      return Array.isArray(configs) ? configs.find(({ name }) => name === id) : undefined;
    },
    save: (settings, { headers }) => mcpService.updateServerConfig(id, { ...(headers ? { headers } : {}), ...settings } as Partial<MCPServerConfig>),
  };
}

const refusalOf = (saved: unknown): string | undefined => (saved as { error?: string } | undefined)?.error;

/**
 * After an update left a setting as the person had it: takes the one of the package
 * instead, or gives the person's back. Answers why it did not work.
 */
export async function takePackageChange(packageName: string, part: Part, whose: 'package' | 'mine'): Promise<{ error?: string; found: boolean }> {
  const file = await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});
  const record = Object.hasOwn(file, packageName) ? file[packageName] : undefined;
  const change = record?.kept?.[partKey(part)];
  const { read, save } = placeOf(part);
  const now = change && await read() as Settings | undefined;
  if (!record || !change || !now) return { found: false };

  if (whose === 'package') change.fields = change.fields.map((field) => ({ ...field, mine: settingAt(now, field.path) }));
  const error = refusalOf(await save(withSettings(now, change.fields.map((field) => ({ path: field.path, value: field[whose] }))), now));
  if (error) return { found: true, error };

  if (whose === 'package' && change.oldApp) {
    delete change.oldApp;
    record.packaged = { ...record.packaged, [partKey(part)]: { ...record.packaged?.[partKey(part)], ...withSettings(now, change.fields.map(({ path, package: value }) => ({ path, value }))) } };
    const isBehind = Object.values(record.kept ?? {}).some(({ oldApp }) => oldApp) || record.summary.servers.some((server) => server.error);
    if (!isBehind && record.summary.package) record.version = record.summary.package.version;
  }
  await saveItem(StorageKey.PACKAGE_INSTALLS, file);
  return { found: true };
}
