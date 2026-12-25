import { StorageKey } from '@/shared/types/storage';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import type { PackageInstallsFile } from './installPackage';

/** Changes the records of the installed packages as they are saved now, one change after the other. */
export function changeInstallRecords<Result>(change: (records: PackageInstallsFile) => Result): Promise<Result> {
  return runInWriteChain(StorageKey.PACKAGE_INSTALLS, async () => {
    const records: PackageInstallsFile = Object.assign(Object.create(null), await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {}));
    const result = change(records);
    await saveItem(StorageKey.PACKAGE_INSTALLS, records);
    return result;
  });
}
