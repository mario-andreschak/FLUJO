import type { WorkflowMeta } from '@/shared/types/workflow';

/**
 * Reads an Ultracode workflow script (#1706). Like Claude Code's workflows it
 * is plain JavaScript with top-level await that starts with
 * `export const meta = { name, description, phases }`, a pure literal: FLUJO
 * reads it without running anything, to show the planned phases before the
 * first run. The rest runs in the code-mode sandbox; `import` is refused.
 */

export const MAX_WORKFLOW_SCRIPT_CHARS = 200_000;

type Literal = string | number | boolean | null | Literal[] | { [key: string]: Literal };

class LiteralError extends Error {}

/** A JSON-like literal parser: objects, arrays, strings, numbers, true/false/null. Nothing that runs. */
class LiteralReader {
  index: number;
  constructor(private readonly text: string, start: number) { this.index = start; }

  private skip(): void {
    for (;;) {
      const rest = this.text.slice(this.index);
      const space = /^\s+/.exec(rest);
      if (space) { this.index += space[0].length; continue; }
      if (rest.startsWith('//')) {
        const end = this.text.indexOf('\n', this.index);
        this.index = end < 0 ? this.text.length : end + 1;
        continue;
      }
      if (rest.startsWith('/*')) {
        const end = this.text.indexOf('*/', this.index + 2);
        if (end < 0) throw new LiteralError('A comment in meta is not closed.');
        this.index = end + 2;
        continue;
      }
      return;
    }
  }

  private peek(): string {
    this.skip();
    return this.text[this.index] ?? '';
  }

  private expect(char: string): void {
    if (this.peek() !== char) throw new LiteralError(`Expected "${char}" in meta at character ${this.index}.`);
    this.index++;
  }

  private string(): string {
    const quote = this.text[this.index];
    if (quote === '`') {
      const end = this.text.indexOf('`', this.index + 1);
      if (end < 0) throw new LiteralError('A text in meta is not closed.');
      const body = this.text.slice(this.index + 1, end);
      if (body.includes('${')) throw new LiteralError('meta must be a pure literal: no ${…} in its texts.');
      this.index = end + 1;
      return body;
    }
    let out = '';
    this.index++;
    while (this.index < this.text.length) {
      const char = this.text[this.index++];
      if (char === quote) return out;
      if (char === '\\') {
        const next = this.text[this.index++];
        const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0' };
        if (next === 'u') {
          const hex = /^[0-9a-fA-F]{4}/.exec(this.text.slice(this.index))?.[0];
          if (!hex) throw new LiteralError('A \\u escape in meta needs four hex digits.');
          out += String.fromCharCode(parseInt(hex, 16));
          this.index += 4;
        } else {
          out += escapes[next] ?? next;
        }
        continue;
      }
      if (char === '\n') throw new LiteralError('A text in meta runs past the end of its line.');
      out += char;
    }
    throw new LiteralError('A text in meta is not closed.');
  }

  value(): Literal {
    const char = this.peek();
    if (char === '{') return this.object();
    if (char === '[') return this.array();
    if (char === '"' || char === "'" || char === '`') return this.string();
    const rest = this.text.slice(this.index);
    const number = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (number) { this.index += number[0].length; return Number(number[0]); }
    for (const [word, value] of [['true', true], ['false', false], ['null', null]] as const) {
      if (rest.startsWith(word) && !/[\w$]/.test(rest[word.length] ?? '')) { this.index += word.length; return value; }
    }
    throw new LiteralError(`meta must be a pure literal (objects, lists, texts, numbers, true, false, null); found "${rest.slice(0, 20)}".`);
  }

  private array(): Literal[] {
    this.expect('[');
    const items: Literal[] = [];
    while (this.peek() !== ']') {
      items.push(this.value());
      if (this.peek() === ',') { this.index++; continue; }
      if (this.peek() !== ']') throw new LiteralError(`Expected "," or "]" in meta at character ${this.index}.`);
    }
    this.index++;
    return items;
  }

  private object(): { [key: string]: Literal } {
    this.expect('{');
    const result: { [key: string]: Literal } = {};
    while (this.peek() !== '}') {
      const char = this.peek();
      let key: string;
      if (char === '"' || char === "'") key = this.string();
      else {
        const word = /^[A-Za-z_$][\w$]*/.exec(this.text.slice(this.index))?.[0];
        if (!word) throw new LiteralError(`meta must be a pure literal: unexpected "${this.text.slice(this.index, this.index + 10)}".`);
        key = word;
        this.index += word.length;
      }
      if (key === '__proto__') throw new LiteralError('meta cannot use the key "__proto__".');
      this.expect(':');
      result[key] = this.value();
      if (this.peek() === ',') { this.index++; continue; }
      if (this.peek() !== '}') throw new LiteralError(`Expected "," or "}" in meta at character ${this.index}.`);
    }
    this.index++;
    return result;
  }
}

type ScanProgress = { steps: number };

const isRegexDot = (char: string | undefined): boolean => char !== undefined
  && char !== '\n' && char !== '\r' && char !== '\u2028' && char !== '\u2029';

/** Strings and comments blanked out, so word checks do not trip over text inside them. */
export function scanWorkflowCode(script: string): { code: string; steps: number } {
  const singleQuoteEnds = new Uint32Array(script.length + 2);
  const doubleQuoteEnds = new Uint32Array(script.length + 2);
  const templateEnds = new Uint32Array(script.length + 2);
  const blockCommentEnds = new Uint32Array(script.length + 2);
  const progress = { steps: 0 };
  let nextBlockCommentEnd = 0;

  for (let index = script.length - 1; index >= 0; index--) {
    progress.steps++;
    const char = script[index];
    const next = script[index + 1];
    singleQuoteEnds[index] = char === "'" ? index + 2
      : char === '\n' ? 0
        : char === '\\' ? (isRegexDot(next) ? singleQuoteEnds[index + 2] : 0)
          : singleQuoteEnds[index + 1];
    doubleQuoteEnds[index] = char === '"' ? index + 2
      : char === '\n' ? 0
        : char === '\\' ? (isRegexDot(next) ? doubleQuoteEnds[index + 2] : 0)
          : doubleQuoteEnds[index + 1];
    templateEnds[index] = char === '`' ? index + 2
      : char === '\\' ? (next === undefined ? 0 : templateEnds[index + 2])
        : templateEnds[index + 1];
    if (char === '*' && next === '/') nextBlockCommentEnd = index + 2;
    blockCommentEnds[index] = nextBlockCommentEnd;
  }

  const output = script.split('');
  const blank = (start: number, end: number) => {
    for (let index = start; index < end; index++) {
      progress.steps++;
      if (script[index] !== '\n') output[index] = ' ';
    }
  };
  let index = 0;
  while (index < script.length) {
    progress.steps++;
    let end = 0;
    if (script[index] === '/' && script[index + 1] === '*') {
      end = blockCommentEnds[index + 2];
    } else if (script[index] === '/' && script[index + 1] === '/') {
      end = index + 2;
      while (end < script.length && script[end] !== '\n') {
        progress.steps++;
        end++;
      }
    } else if (script[index] === "'") {
      end = singleQuoteEnds[index + 1] - 1;
    } else if (script[index] === '"') {
      end = doubleQuoteEnds[index + 1] - 1;
    } else if (script[index] === '`') {
      end = templateEnds[index + 1] - 1;
    }
    if (end > index) {
      blank(index, end);
      index = end;
    } else {
      index++;
    }
  }
  return { code: output.join(''), steps: progress.steps };
}

const isWhitespace = (char: string | undefined): boolean => char !== undefined && /\s/.test(char);

function skipWhitespace(script: string, start: number, progress: ScanProgress): number {
  let index = start;
  while (isWhitespace(script[index])) {
    progress.steps++;
    index++;
  }
  return index;
}

function scanWord(script: string, start: number, word: string, progress: ScanProgress): number | undefined {
  for (let offset = 0; offset < word.length; offset++) {
    progress.steps++;
    if (script[start + offset] !== word[offset]) return undefined;
  }
  return start + word.length;
}

function scanMetaDeclaration(script: string, start: number, progress: ScanProgress): number | undefined {
  let index = scanWord(script, start, 'export', progress);
  if (index === undefined || !isWhitespace(script[index])) return undefined;
  index = skipWhitespace(script, index, progress);
  index = scanWord(script, index, 'const', progress);
  if (index === undefined || !isWhitespace(script[index])) return undefined;
  index = skipWhitespace(script, index, progress);
  index = scanWord(script, index, 'meta', progress);
  if (index === undefined) return undefined;
  index = skipWhitespace(script, index, progress);
  progress.steps++;
  if (script[index] !== '=') return undefined;
  return skipWhitespace(script, index + 1, progress);
}

export function scanWorkflowMetaStart(script: string): { end: number | undefined; steps: number } {
  const reachable = new Uint8Array(script.length + 1);
  reachable[0] = 1;
  let blockContentStart = Number.POSITIVE_INFINITY;
  let lineComment = false;
  const progress = { steps: 0 };

  for (let index = 0; index < script.length; index++) {
    progress.steps++;
    const outside = reachable[index] === 1;
    if (outside && script[index] === 'e') {
      const end = scanMetaDeclaration(script, index, progress);
      if (end !== undefined) return { end, steps: progress.steps };
    }
    if (lineComment && script[index] === '\n') {
      reachable[index + 1] = 1;
      lineComment = false;
    }
    if (index >= blockContentStart && script[index] === '*' && script[index + 1] === '/') {
      reachable[index + 2] = 1;
    }
    if (!outside) continue;
    if (isWhitespace(script[index])) {
      reachable[index + 1] = 1;
    } else if (script[index] === '/' && script[index + 1] === '/') {
      lineComment = true;
    } else if (script[index] === '/' && script[index + 1] === '*') {
      blockContentStart = Math.min(blockContentStart, index + 2);
    }
  }

  return { end: undefined, steps: progress.steps };
}

export type ParsedWorkflow =
  | { ok: true; meta: WorkflowMeta; body: string }
  | { ok: false; error: string };

function readMeta(value: Literal): WorkflowMeta | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'meta must be an object.';
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name) return 'meta needs a "name".';
  if (value.description !== undefined && typeof value.description !== 'string') return 'meta "description" must be a text.';
  const phases: WorkflowMeta['phases'] = [];
  if (value.phases !== undefined) {
    if (!Array.isArray(value.phases)) return 'meta "phases" must be a list.';
    for (const phase of value.phases) {
      if (typeof phase === 'string' && phase.trim()) { phases.push({ title: phase.trim() }); continue; }
      if (!phase || typeof phase !== 'object' || Array.isArray(phase) || typeof phase.title !== 'string' || !phase.title.trim()) {
        return 'Each phase in meta needs a "title".';
      }
      phases.push({ title: phase.title.trim(), ...(typeof phase.detail === 'string' && phase.detail.trim() ? { detail: phase.detail.trim() } : {}) });
    }
  }
  return {
    name: name.slice(0, 120),
    ...(typeof value.description === 'string' && value.description.trim() ? { description: value.description.trim().slice(0, 2000) } : {}),
    phases: phases.slice(0, 50),
  };
}

export function parseWorkflowScript(script: unknown): ParsedWorkflow {
  if (typeof script !== 'string' || !script.trim()) return { ok: false, error: 'Give the workflow script.' };
  if (script.length > MAX_WORKFLOW_SCRIPT_CHARS) return { ok: false, error: `A workflow script may have at most ${MAX_WORKFLOW_SCRIPT_CHARS} characters.` };
  const code = scanWorkflowCode(script).code;
  if (/(^|[^\w$.])import\s*\(/.test(code)) return { ok: false, error: 'import() is not available in workflows. Use agent(), tools and args instead.' };
  if (/(^|\n)\s*import[\s{*'"]/.test(code)) return { ok: false, error: 'import is not available in workflows. Use agent(), tools and args instead.' };
  if (/(^|[^\w$.])require\s*\(/.test(code)) return { ok: false, error: 'require() is not available in workflows.' };
  const start = scanWorkflowMetaStart(script).end;
  if (start === undefined) return { ok: false, error: 'A workflow script starts with `export const meta = { name, description, phases }`.' };
  let reader: LiteralReader;
  let value: Literal;
  try {
    reader = new LiteralReader(script, start);
    value = reader.value();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const meta = readMeta(value);
  if (typeof meta === 'string') return { ok: false, error: meta };
  if (/(^|\n)\s*export\s/.test(code.slice(reader.index))) return { ok: false, error: 'Only `meta` may be exported from a workflow script.' };
  const literalEnd = reader.index;
  const body = `const meta = ${script.slice(start, literalEnd)}${script.slice(literalEnd)}`;
  return { ok: true, meta, body };
}
