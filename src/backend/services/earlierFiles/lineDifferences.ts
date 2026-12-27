import { looksLikeText, utf16Of } from '@/shared/chatAttachments/formats';
import type { FileStep } from '@/shared/types/earlierFiles';
import { changedLines } from '@/shared/utils/changedLines';
import type { KeptText } from './earlierFilesWorker';

export type LineDifferences = Pick<FileStep, 'added' | 'removed' | 'lines' | 'noLines'>;

const none = (noLines: FileStep['noLines']): LineDifferences => ({ added: 0, removed: 0, lines: [], noLines });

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
  return changedLines(before, after);
}
