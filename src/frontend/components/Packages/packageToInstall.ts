import type { PackagePlace } from '@/frontend/services/packages';

export interface PackageToInstall {
  from: PackagePlace;
  name: string;
  version?: string;
  isUpdate?: boolean;
}

/** What a person opens as a package. Whether it is one is said where its content is shown. */
export async function packageInFile(file: File): Promise<PackageToInstall> {
  const manifest = await file.text().then((text): unknown => JSON.parse(text)).catch(() => null);
  const { name } = (manifest ?? {}) as { name?: unknown };
  return { from: { manifest }, name: typeof name === 'string' && name ? name : file.name };
}
