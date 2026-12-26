import { mcpService } from '@/backend/services/mcp';
import { appCalled } from '@/backend/services/mcp/appNames';
import type { FlujoPackage } from '@/shared/types/package/package';
import { StorageKey } from '@/shared/types/storage';
import { agentWithAppNames } from '@/utils/shared/appNamesInAgent';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import type { PackageInstallsFile } from './installPackage';
import { partKey } from './keepChanges';

/** Changes the records of the installed packages as they are saved now, one change after the other. */
export function changeInstallRecords<Result>(change: (records: PackageInstallsFile) => Result): Promise<Result> {
  return runInWriteChain(StorageKey.PACKAGE_INSTALLS, async () => {
    const records: PackageInstallsFile = Object.assign(Object.create(null), await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {}));
    const result = change(records);
    await saveItem(StorageKey.PACKAGE_INSTALLS, records);
    return result;
  });
}

/** The package with the names that the apps it brought have here. */
export async function withAppNamesHere(manifest: FlujoPackage): Promise<FlujoPackage> {
  const records = await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});
  const brought = Object.hasOwn(records, manifest.name) ? records[manifest.name].entities?.servers ?? [] : [];
  const configs = brought.length > 0 ? await mcpService.loadServerConfigs() : [];
  if (!Array.isArray(configs)) return manifest;
  const apps = configs.filter(({ name }) => brought.includes(name));
  const names = new Map((manifest.mcpServers ?? []).flatMap(({ name }): Array<[string, string]> => {
    const here = appCalled(apps, name)?.name;
    return here && here !== name ? [[name, here]] : [];
  }));
  if (names.size === 0) return manifest;
  const nameHere = (name: string) => names.get(name) ?? name;
  return {
    ...manifest,
    mcpServers: manifest.mcpServers.map((server) => ({ ...server, name: nameHere(server.name) })),
    flows: manifest.flows.map(({ flow, references }) => ({
      flow: agentWithAppNames(flow, names),
      ...(references ? { references: { ...references, mcpServerNames: references.mcpServerNames?.map(nameHere) } } : {}),
    })),
    plannedExecutions: manifest.plannedExecutions.map((automation) => 'serverName' in automation.trigger
      ? { ...automation, trigger: { ...automation.trigger, serverName: nameHere(automation.trigger.serverName) } }
      : automation),
  };
}

/** The next update of a package finds the app it brought under the new name, and so does removing the package. */
export async function renameAppInPackages(from: string, to: string): Promise<void> {
  const isNamed = ({ entities }: PackageInstallsFile[string]) => entities?.servers?.includes(from);
  if (!Object.values(await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {})).some(isNamed)) return;
  const nameNow = (name: string) => name === from ? to : name;
  const [keyBefore, keyNow] = [from, to].map((id) => partKey({ type: 'server', id }));
  await changeInstallRecords((records) => {
    for (const { entities, created, packaged, kept, summary } of Object.values(records).filter(isNamed)) {
      entities.servers = entities.servers.map(nameNow);
      if (created) created.servers = created.servers.map(nameNow);
      for (const server of summary.servers) if (server.serverName) server.serverName = nameNow(server.serverName);
      for (const parts of [packaged, kept] as Array<Record<string, unknown> | undefined>) {
        if (!parts || !(keyBefore in parts)) continue;
        parts[keyNow] = parts[keyBefore];
        delete parts[keyBefore];
      }
    }
  });
}
