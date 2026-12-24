/** @jest-environment node */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { NextRequest } from 'next/server';
import type { ReferenceFileMatches } from '@/shared/types/referenceSearch';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: <T,>(handler: T): T => handler }));

import { GET } from '@/app/api/reference-search/files/route';

let root: string;

async function search(query: Record<string, string>): Promise<ReferenceFileMatches[]> {
  const params = new URLSearchParams({ roots: JSON.stringify([root]), ...query });
  const response = await GET(new Request(`http://localhost:4200/api/reference-search/files?${params}`, {
    headers: { host: 'localhost:4200' },
  }) as unknown as NextRequest);
  return (await response.text()).trim().split('\n').map(line => JSON.parse(line));
}

describe('GET /api/reference-search/files', () => {
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'flujo-file-search-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('finds a file however deep its folder is', async () => {
    const deep = path.join(root, ...Array.from({ length: 40 }, () => 'd'));
    await mkdir(deep, { recursive: true });
    await writeFile(path.join(deep, 'needle.txt'), '');
    const last = (await search({ q: 'needle.txt' })).at(-1)!;
    expect(last).toEqual({ items: [{ path: path.join(deep, 'needle.txt'), name: 'needle.txt', isDirectory: false }], more: false, done: true });
  });

  it('finds the last of more than 20,000 files, and says when more match than it lists', async () => {
    const folders = Array.from({ length: 21 }, (_, index) => path.join(root, `folder-${index}`));
    for (const folder of folders) {
      await mkdir(folder);
      await Promise.all(Array.from({ length: 1_000 }, (_, index) => writeFile(path.join(folder, `note-${index}.md`), '')));
    }
    await writeFile(path.join(folders.at(-1)!, 'wanted.md'), '');
    expect((await search({ q: 'wanted.md' })).at(-1)).toMatchObject({ items: [{ name: 'wanted.md' }], done: true });
    const broad = (await search({ q: 'note' })).at(-1)!;
    expect(broad.items).toHaveLength(50);
    expect(broad).toMatchObject({ more: true, done: true });
  }, 120_000);

  it('lists only folders when folders are asked for', async () => {
    await mkdir(path.join(root, 'plans'));
    await writeFile(path.join(root, 'plans.md'), '');
    expect((await search({ q: 'plans', only: 'folders' })).at(-1)!.items).toEqual([
      { path: path.join(root, 'plans'), name: 'plans', isDirectory: true },
    ]);
  });
});
