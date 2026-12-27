import { StorageKey } from '@/shared/types/storage';
import { stableStringify } from '@/backend/services/sharedItems/kinds';
import type { FlujoPackage } from '@/shared/types/package/package';
import { loadItem } from '@/utils/storage/backend';
import { getCurrentWorkspace } from '@/utils/workspace';
import type { InstallPackageInput, PackageInstallRecord, PackageInstallsFile } from './installPackage';
import { withFilePackageNameAllocation } from './packageOperations';

const readRecords = () => loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});

interface FilePackageReservation {
  token: object;
  manifest: FlujoPackage;
}

declare global {
  var __flujo_file_package_name_reservations: Map<string, Map<string, Set<FilePackageReservation>>> | undefined;
}

const reservations = global.__flujo_file_package_name_reservations ??= new Map();

const entityNames = (manifest: FlujoPackage) => ({
  flows: new Set(manifest.flows.map(({ flow }) => flow.id)),
  models: new Set(manifest.models.map(model => model.displayName || model.name)),
  servers: new Set(manifest.mcpServers.map(server => server.name)),
});

function sharesIdentity(
  manifest: FlujoPackage,
  other: { flows: Iterable<string>; models: Iterable<string>; servers: Iterable<string> },
): boolean {
  const own = entityNames(manifest);
  const otherFlows = new Set(other.flows);
  if (own.flows.size > 0) return [...own.flows].some(id => otherFlows.has(id));
  const otherModels = new Set(other.models);
  const otherServers = new Set(other.servers);
  return [...own.models].some(name => otherModels.has(name))
    || [...own.servers].some(name => otherServers.has(name));
}

function nameOfItsOwn(
  manifest: FlujoPackage,
  records: PackageInstallsFile,
  held: Map<string, Set<FilePackageReservation>>,
): string {
  const isItsOwn = (name: string) => {
    if (Object.hasOwn(records, name)) {
      const { flows = {}, models = {}, servers = [] } = records[name].entities ?? {};
      return sharesIdentity(manifest, {
        flows: Object.keys(flows),
        models: Object.keys(models),
        servers,
      });
    }
    const occupants = held.get(name);
    if (!occupants?.size) return true;
    return [...occupants].some(({ manifest: other }) => {
      const names = entityNames(other);
      return sharesIdentity(manifest, names);
    });
  };
  let name = manifest.name;
  for (let number = 2; !isItsOwn(name); number += 1) name = `${manifest.name} ${number}`;
  return name;
}

/** The version of the package that is installed already. */
export async function versionHere(name: string): Promise<{ installedVersion?: string }> {
  const records = await readRecords();
  return Object.hasOwn(records, name) ? { installedVersion: records[name].version } : {};
}

/** True only when another installation replaced the deleted package record. */
export async function packageWasInstalledAgain(deleted: PackageInstallRecord): Promise<boolean> {
  const records = await readRecords();
  return Object.hasOwn(records, deleted.packageName)
    && stableStringify(records[deleted.packageName]) !== stableStringify(deleted);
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
  const held = reservations.get(getCurrentWorkspace()) ?? new Map();
  return { ...manifest, name: nameOfItsOwn(manifest, await readRecords(), held) };
}

/** Keep one final file-package name occupied until every mutation under that name has finished. */
export async function withReservedFilePackageName<T>(
  manifest: FlujoPackage,
  task: (named: FlujoPackage) => Promise<T>,
): Promise<T> {
  const workspace = getCurrentWorkspace();
  const token = {};
  let name = '';
  await withFilePackageNameAllocation(async () => {
    const held = reservations.get(workspace) ?? new Map<string, Set<FilePackageReservation>>();
    reservations.set(workspace, held);
    name = nameOfItsOwn(manifest, await readRecords(), held);
    const occupants = held.get(name) ?? new Set<FilePackageReservation>();
    occupants.add({ token, manifest });
    held.set(name, occupants);
  });
  try {
    return await task({ ...manifest, name });
  } finally {
    const held = reservations.get(workspace);
    const occupants = held?.get(name);
    if (occupants) {
      for (const reservation of occupants) {
        if (reservation.token === token) occupants.delete(reservation);
      }
      if (occupants.size === 0) held!.delete(name);
    }
    if (held?.size === 0) reservations.delete(workspace);
  }
}
