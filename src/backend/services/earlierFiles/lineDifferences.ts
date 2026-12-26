import { structuredPatch } from 'diff';
import { looksLikeText, utf16Of } from '@/shared/chatAttachments/formats';
import type { ChangedLine, FileStep } from '@/shared/types/earlierFiles';
import type { KeptText } from './earlierFilesWorker';

type LineDifferences = Pick<FileStep, 'added' | 'removed' | 'lines' | 'noLines'>;

const none = (noLines: FileStep['noLines']): LineDifferences => ({ added: 0, removed: 0, lines: [], noLines });
const kinds: Record<string, ChangedLine['kind'] | undefined> = { '+': 'added', '-': 'removed', ' ': 'same' };

/** The text in a file, and nothing for any other kind of file. A PDF can look like text. */
function textIn(data: Uint8Array = new Uint8Array()): string | undefined {
  const utf16 = utf16Of(data);
  if (utf16) return new TextDecoder(utf16).decode(data);
  const text = looksLikeText(data) ? Buffer.from(data).toString('utf8') : undefined;
  return text?.startsWith('%PDF-') ? undefined : text;
}

/** The lines that came and went, with a few around them. */
export function lineDifferences(was: KeptText, now: KeptText): LineDifferences {
  if (was.isLarge || now.isLarge) return none('large');
  if (was.isMissing || now.isMissing) return none('missing');
  const [before, after] = [textIn(was.data), textIn(now.data)];
  if (before === undefined || after === undefined) return none('binary');
  const patch = structuredPatch('', '', before, after, '', '', { context: 3, timeout: 1000 });
  if (!patch) return none('large');
  const lines = patch.hunks.flatMap(({ oldStart, newStart, lines: written }, index): ChangedLine[] => {
    let removedAt = oldStart, addedAt = newStart;
    const found = written.flatMap((line): ChangedLine[] => {
      const kind = kinds[line[0]];
      if (!kind) return [];
      const number = kind === 'removed' ? removedAt : addedAt;
      if (kind !== 'added') removedAt++;
      if (kind !== 'removed') addedAt++;
      return [{ kind, text: line.slice(1), number }];
    });
    return index === 0 && newStart <= 1 ? found : [{ kind: 'gap', text: '' }, ...found];
  });
  const count = (kind: ChangedLine['kind']) => lines.filter(line => line.kind === kind).length;
  return { added: count('added'), removed: count('removed'), lines };
}
