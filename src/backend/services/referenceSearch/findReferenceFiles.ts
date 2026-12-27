import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fitTo } from '@/shared/utils/searchWords';
import type { ReferenceFile, ReferenceFileMatches } from '@/shared/types/referenceSearch';

const PAGE_SIZE = 50;
const REPORT_EVERY_MS = 250;
const SKIPPED_FOLDERS = new Set(['.git', '.next', 'node_modules', 'dist', 'build', '.cache']);

/** The best matches seen, in a list that never grows with the size of the folder. */
class BestMatches {
  private kept: Array<ReferenceFile & { score: number }> = [];
  private count = 0;

  add(file: ReferenceFile, score: number): void {
    this.count += 1;
    this.kept.push({ ...file, score });
    if (this.kept.length >= PAGE_SIZE * 20) this.trim();
  }

  private trim(): void {
    this.kept = this.kept.sort((a, b) => a.score - b.score || a.name.length - b.name.length || a.name.localeCompare(b.name)).slice(0, PAGE_SIZE);
  }

  report(done: boolean): ReferenceFileMatches {
    this.trim();
    return {
      items: this.kept.map(({ score: _score, ...file }) => file),
      more: this.count > this.kept.length,
      done,
    };
  }
}

/**
 * Looks through every folder below `roots`, the nearest ones first, until all
 * were seen or the caller leaves. What was found so far is reported on the way,
 * so a large project shows its first matches at once.
 */
export async function findReferenceFiles(
  { roots, query, onlyFolders = false }: { roots: string[]; query: string; onlyFolders?: boolean },
  report: (matches: ReferenceFileMatches) => void,
  signal?: AbortSignal,
): Promise<void> {
  const typed = query.replaceAll('\\', '/');
  const isPath = typed.includes('/');
  const fitOf = fitTo(typed);
  const best = new BestMatches();
  const seen = new Set<string>();
  let reportedAt = Date.now();
  let level = roots.map(root => ({ directory: root, inside: '' }));
  while (level.length > 0) {
    const deeper: typeof level = [];
    for (const { directory, inside } of level) {
      if (signal?.aborted) return;
      if (seen.has(directory)) continue;
      seen.add(directory);
      const entries = await fs.readdir(directory, { withFileTypes: true, encoding: 'utf8' }).catch(() => []);
      for (const entry of entries) {
        const entryPath = path.join(directory, entry.name);
        const isDirectory = entry.isDirectory();
        const shownPath = `${inside}${entry.name}`;
        const score = onlyFolders && !isDirectory ? undefined : fitOf(isPath ? shownPath : entry.name, shownPath);
        if (score !== undefined) best.add({ path: entryPath, name: entry.name, isDirectory }, score);
        if (isDirectory && !SKIPPED_FOLDERS.has(entry.name)) deeper.push({ directory: entryPath, inside: `${shownPath}/` });
      }
      if (Date.now() - reportedAt >= REPORT_EVERY_MS) {
        report(best.report(false));
        reportedAt = Date.now();
      }
    }
    level = deeper;
  }
  report(best.report(true));
}
