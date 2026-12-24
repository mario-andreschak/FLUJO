export interface PatchLine {
  kind: 'added' | 'removed' | 'same' | 'gap';
  text: string;
  /** Where the line stands in the file: as it was for a removed line, as it is now for the others. */
  number?: number;
}

export interface FilePatch {
  path: string;
  /** Its name before, when it got another one. */
  before?: string;
  kind: 'new' | 'deleted' | 'renamed' | 'changed';
  added: number;
  removed: number;
  isBinary: boolean;
  lines: PatchLine[];
}

const signs: Record<string, PatchLine['kind'] | undefined> = { '+': 'added', '-': 'removed', ' ': 'same' };

const escapes: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };

/** Git writes a name with other than plain letters as "a\303\244.txt": the bytes of it, in quotes. */
function nameOf(written: string): string {
  const quoted = /^"(.*)"\t?$/.exec(written)?.[1];
  if (quoted === undefined) return written.replace(/\t$/, '');
  const bytes = [...quoted.matchAll(/\\(\d{3})|\\(.)|([^\\]+)/g)].flatMap(([, octal, escaped, plain]) => {
    if (octal) return [Number.parseInt(octal, 8)];
    return escaped ? [escapes[escaped]] : [...new TextEncoder().encode(plain)];
  });
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** `a/old/name` and `b/new/name` without the letter git puts before them. */
const pathOf = (written: string): string | undefined => {
  const name = nameOf(written);
  return name === '/dev/null' ? undefined : name.replace(/^[ab]\//, '');
};

function readFile(lines: readonly string[]): FilePatch {
  const file: FilePatch = { path: '', kind: 'changed', added: 0, removed: 0, isBinary: false, lines: [] };
  let left = { old: 0, new: 0 };
  let number = { old: 0, new: 0 };
  let before: string | undefined;
  let after: string | undefined;
  const same = /^diff --git a\/(.*) b\/\1$/.exec(lines[0])?.[1];
  for (const line of lines) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    const kind = signs[line[0]];
    if (hunk && left.old <= 0 && left.new <= 0) {
      number = { old: Number(hunk[1]), new: Number(hunk[3]) };
      left = { old: Number(hunk[2] ?? 1), new: Number(hunk[4] ?? 1) };
      file.lines.push({ kind: 'gap', text: hunk[5] });
    } else if ((left.old > 0 || left.new > 0) && kind) {
      file.lines.push({ kind, text: line.slice(1), number: kind === 'removed' ? number.old : number.new });
      if (kind !== 'added') { number.old += 1; left.old -= 1; }
      if (kind !== 'removed') { number.new += 1; left.new -= 1; }
      if (kind === 'added') file.added += 1;
      if (kind === 'removed') file.removed += 1;
    } else if (line.startsWith('--- ')) before = pathOf(line.slice(4));
    else if (line.startsWith('+++ ')) after = pathOf(line.slice(4));
    else if (line.startsWith('rename from ')) before = nameOf(line.slice(12));
    else if (line.startsWith('rename to ')) after = nameOf(line.slice(10));
    else if (line.startsWith('new file')) file.kind = 'new';
    else if (line.startsWith('deleted file')) file.kind = 'deleted';
    else if (line.startsWith('Binary files') || line.startsWith('GIT binary patch')) file.isBinary = true;
  }
  file.path = after ?? before ?? same ?? '';
  if (before !== undefined && after !== undefined && before !== after) {
    file.kind = 'renamed';
    file.before = before;
  }
  return file;
}

/** What `git diff` wrote, file by file. */
export function readPatch(text: string): FilePatch[] {
  const starts = [...text.matchAll(/^diff --git /gm)].map(({ index }) => index);
  return starts.map((start, position) =>
    readFile(text.slice(start, starts[position + 1]).replace(/\r?\n$/, '').split('\n')));
}
