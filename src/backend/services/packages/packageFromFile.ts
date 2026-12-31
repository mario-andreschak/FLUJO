import { mcpService } from '@/backend/services/mcp';
import { appCalled } from '@/backend/services/mcp/appNames';
import { StorageKey } from '@/shared/types/storage';
import type { FlujoPackage } from '@/shared/types/package/package';
import { loadItem } from '@/utils/storage/backend';
import type { InstallPackageInput, PackageInstallsFile } from './installPackage';
import { deterministicExecutionId } from './packageFlowIdentity';

const readRecords = () => loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});

/** The version of the package that is installed already. */
export async function versionHere(name: string): Promise<{ installedVersion?: string }> {
  const records = await readRecords();
  return Object.hasOwn(records, name) ? { installedVersion: records[name].version } : {};
}

/** What the file holds, or what one held that was installed earlier. */
export async function manifestOfFile({ manifest, packageName = '' }: InstallPackageInput): Promise<unknown> {
  if (manifest !== undefined) return manifest;
  return (await readRecords())[packageName]?.file;
}

/**
 * Names in the directory are unique, those of files are not: two people can share different agents under one name. The
 * second one gets a number, so that it does not take the place of the first. A newer file of the same agents does.
 */
export async function withNameOfItsOwn(manifest: FlujoPackage): Promise<FlujoPackage> {
  const records = await readRecords();
  const configs = manifest.flows.length === 0 && manifest.mcpServers.length > 0
    ? await mcpService.loadServerConfigs().catch(() => [])
    : [];
  const allApps = Array.isArray(configs) ? configs : [];
  const isItsOwn = (name: string) => {
    if (!Object.hasOwn(records, name)) return true;
    const { entities, modelMappings = {} } = records[name];
    const { flows = {}, models = {}, servers = [], plannedExecutions = [] } = entities ?? {};
    if (manifest.flows.length > 0) return manifest.flows.some(({ flow }) => Object.hasOwn(flows, flow.id));
    const broughtApps = allApps.filter((app) => servers.includes(app.name));
    return manifest.models.some((model) => Object.hasOwn(models, model.displayName || model.name) || Object.hasOwn(modelMappings, model.id))
      || manifest.mcpServers.some((app) => servers.includes(app.name) || Boolean(appCalled(broughtApps, app.name)))
      || manifest.plannedExecutions.some((pe) => plannedExecutions.includes(deterministicExecutionId(name, pe.name)));
  };
  let name = manifest.name;
  for (let number = 2; !isItsOwn(name); number += 1) name = `${manifest.name} ${number}`;
  return { ...manifest, name };
}
