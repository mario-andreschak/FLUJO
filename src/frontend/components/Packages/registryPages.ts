import type { RegistryPackageSearchResult, RegistryPackageSummary } from '@/shared/types/package/registry';

export interface PackagePages {
  items: RegistryPackageSummary[];
  /** How many pages of the registry these packages are. */
  count: number;
  /** The ids of the last page read, in the registry's order. */
  lastPage: string[];
  hasMore: boolean;
}

type ReadPage = (page: number) => Promise<RegistryPackageSearchResult>;

const NONE: PackagePages = { items: [], count: 0, lastPage: [], hasMore: true };

const idsOf = (page: RegistryPackageSearchResult) => page.items.map((pkg) => pkg.id);

const withPage = (held: PackagePages, page: RegistryPackageSearchResult): PackagePages => ({
  items: [...new Map([...held.items, ...page.items].map((pkg) => [pkg.id, pkg])).values()],
  count: held.count + 1,
  lastPage: idsOf(page),
  hasMore: page.items.length > 0 && (held.count + 1) * page.pageSize < page.total,
});

/**
 * Reads one page more. The registry numbers its pages, so a package that was published or removed in between moves all
 * the others. The last page is read again after the new one, and when it changed, the whole list is read anew.
 */
export async function readMorePackages(read: ReadPage, held: PackagePages = NONE): Promise<PackagePages> {
  if (held.count > 0) {
    const next = await read(held.count + 1).catch(() => null);
    const again = await read(held.count).catch(() => null);
    if (again && idsOf(again).join('\n') === held.lastPage.join('\n')) {
      if (held.count * again.pageSize >= again.total) return { ...held, hasMore: false };
      return withPage(held, next ?? await read(held.count + 1));
    }
  }
  let pages = NONE;
  while (pages.hasMore && pages.count <= held.count) pages = withPage(pages, await read(pages.count + 1));
  return pages;
}
