import { readMorePackages, type PackagePages } from '@/frontend/components/Packages/registryPages';
import type { RegistryPackageSummary } from '@/shared/types/package/registry';

/** Answers like the online registry: pages of a fixed size, and an error for a page after the last one. */
const registry = (names: string[]) => {
  const state = { names };
  const read = jest.fn(async (page: number) => {
    const start = (page - 1) * 2;
    if (page > 1 && start >= state.names.length) throw new Error('Bad gateway');
    return {
      items: state.names.slice(start, start + 2).map((id) => ({ id, name: id }) as RegistryPackageSummary),
      page, pageSize: 2, total: state.names.length,
    };
  });
  return { state, read };
};
const ids = (pages: PackagePages) => pages.items.map((pkg) => pkg.id);

describe('readMorePackages', () => {
  it('reads page after page and stops at the end without asking for more', async () => {
    const { read } = registry(['a', 'b', 'c', 'd']);
    const first = await readMorePackages(read);
    expect(ids(first)).toEqual(['a', 'b']);
    const second = await readMorePackages(read, first);
    expect(ids(second)).toEqual(['a', 'b', 'c', 'd']);
    expect(second.hasMore).toBe(false);
    expect(Math.max(...read.mock.calls.map(([page]) => page))).toBe(2);
  });

  it('shows a package that was published in between, and none twice', async () => {
    const { state, read } = registry(['a', 'b', 'c', 'd', 'e']);
    const first = await readMorePackages(read);
    state.names = ['new', 'a', 'b', 'c', 'd', 'e'];
    let pages = await readMorePackages(read, first);
    while (pages.hasMore) pages = await readMorePackages(read, pages);
    expect(ids(pages)).toEqual(state.names);
  });

  it('misses nothing when a package was removed in between', async () => {
    const { state, read } = registry(['a', 'b', 'c', 'd', 'e']);
    const first = await readMorePackages(read);
    state.names = ['b', 'c', 'd', 'e'];
    const pages = await readMorePackages(read, first);
    expect(ids(pages)).toEqual(['b', 'c', 'd', 'e']);
  });

  it('misses nothing when a package is removed while it reads', async () => {
    const { state, read } = registry(['a', 'b', 'c', 'd', 'e']);
    const first = await readMorePackages(read);
    const answer = read.getMockImplementation()!;
    let reads = 0;
    read.mockImplementation(async (page) => {
      reads += 1;
      if (reads === 2) state.names = ['b', 'c', 'd', 'e'];
      return answer(page);
    });
    expect(ids(await readMorePackages(read, first))).toEqual(['b', 'c', 'd', 'e']);
  });

  it('starts anew when the last page it read is gone', async () => {
    const { state, read } = registry(['a', 'b', 'c', 'd', 'e']);
    let pages = await readMorePackages(read, await readMorePackages(read));
    state.names = ['a', 'b'];
    pages = await readMorePackages(read, pages);
    expect(ids(pages)).toEqual(['a', 'b']);
    expect(pages.hasMore).toBe(false);
  });

  it('says when the registry does not answer', async () => {
    const { read } = registry(['a', 'b', 'c']);
    const first = await readMorePackages(read);
    read.mockRejectedValue(new Error('offline'));
    await expect(readMorePackages(read, first)).rejects.toThrow('offline');
  });
});
