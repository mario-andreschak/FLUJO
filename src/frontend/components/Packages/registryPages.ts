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

async function addNextPage(read: ReadPage, held: PackagePages): Promise<PackagePages> {
  const count = held.count + 1;
  const page = await read(count);
  return {
    items: [...new Map([...held.items, ...page.items].map((pkg) => [pkg.id, pkg])).values()],
    count,
    lastPage: idsOf(page),
    hasMore: page.items.length > 0 && count * page.pageSize < page.total,
  };
}

/**
 * Reads one page more. The registry numbers its pages, so a package that was published or removed in between moves all
 * the others. The last page is read again first, and when it changed, the whole list is read anew.
 */
export async function readMorePackages(read: ReadPage, held: PackagePages = NONE): Promise<PackagePages> {
  if (held.count > 0) {
    const again = await read(held.count).catch(() => null);
    if (again && idsOf(again).join('\n') === held.lastPage.join('\n')) {
      return held.count * again.pageSize < again.total ? addNextPage(read, held) : { ...held, hasMore: false };
    }
  }
  let pages = NONE;
  while (pages.hasMore && pages.count <= held.count) pages = await addNextPage(read, pages);
  return pages;
}
