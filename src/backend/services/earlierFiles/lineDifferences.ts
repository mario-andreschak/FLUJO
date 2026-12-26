import { structuredPatch } from 'diff';
import type { ChangedLine, FileStep } from '@/shared/types/earlierFiles';
import type { KeptText } from './earlierFilesWorker';

type LineDifferences = Pick<FileStep, 'added' | 'removed' | 'lines' | 'noLines'>;

const none = (noLines: FileStep['noLines']): LineDifferences => ({ added: 0, removed: 0, lines: [], noLines });
const kinds: Record<string, ChangedLine['kind'] | undefined> = { '+': 'added', '-': 'removed', ' ': 'same' };

/** The lines that came and went, with a few around them. */
export function lineDifferences(was: KeptText, now: KeptText): LineDifferences {
  if (was.isBinary || now.isBinary) return none('binary');
  if (was.isLarge || now.isLarge) return none('large');
  if (was.isMissing || now.isMissing) return none('missing');
  const patch = structuredPatch('', '', was.text ?? '', now.text ?? '', '', '', { context: 3, timeout: 1000 });
  if (!patch) return none('large');
  const lines = patch.hunks.flatMap(({ oldStart, newStart, lines: written }, index): ChangedLine[] => {
    let before = oldStart, after = newStart;
    const found = written.flatMap((line): ChangedLine[] => {
      const kind = kinds[line[0]];
      if (!kind) return [];
      const number = kind === 'removed' ? before : after;
      if (kind !== 'added') before++;
      if (kind !== 'removed') after++;
      return [{ kind, text: line.slice(1), number }];
    });
    return index === 0 && newStart <= 1 ? found : [{ kind: 'gap', text: '' }, ...found];
  });
  const count = (kind: ChangedLine['kind']) => lines.filter(line => line.kind === kind).length;
  return { added: count('added'), removed: count('removed'), lines };
}
