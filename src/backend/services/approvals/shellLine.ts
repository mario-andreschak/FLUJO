/**
 * What a line of shell text runs, read the way the shell that gets it reads it. Whatever is not certain makes the
 * whole line unclear: one question too many is safe, a hidden command is not.
 */

export type ShellGrammar = 'posix' | 'powershell' | 'cmd';

/** A word as the program gets it. `undefined`: only the running shell knows it (a variable, the output of a command). */
export type Word = string | undefined;

export interface PlainCommand {
  words: Word[];
  /** Files the shell itself writes or reads for it. */
  writes: Word[];
  reads: Word[];
  /** Names of the variables the line sets for it, and of those it uses. */
  sets: string[];
  uses: string[];
  /** Its input: the output of the command before it, or text that stands in the line. */
  fed?: 'pipe' | 'text';
  /** It only runs when the one before it went well. */
  isAfterSuccess?: boolean;
}

/** `open` and `close` hold what runs in a shell of its own: a change of folder in it ends with it. */
export type LinePart = PlainCommand | 'open' | 'close';

class Unclear extends Error {}

function unclear(): never {
  throw new Unclear();
}

const emptyCommand = (): PlainCommand => ({ words: [], writes: [], reads: [], sets: [], uses: [] });

abstract class LineReader {
  readonly parts: LinePart[] = [];
  protected at = 0;
  protected now = emptyCommand();

  constructor(protected readonly text: string) {}

  /** Reads commands up to `end`, or to the end of the text. */
  protected abstract list(end?: string): void;

  read(): LinePart[] {
    this.list();
    return this.parts;
  }

  protected get next(): string { return this.text[this.at] ?? ''; }

  protected starts(token: string): boolean { return this.text.startsWith(token, this.at); }

  /** Reads what a sticky pattern finds right here. */
  protected take(pattern: RegExp): RegExpExecArray | undefined {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.text) ?? undefined;
    if (found) this.at += found[0].length;
    return found;
  }

  protected upTo(end: string): string {
    const stop = this.text.indexOf(end, this.at);
    if (stop < 0) unclear();
    const content = this.text.slice(this.at, stop);
    this.at = stop + end.length;
    return content;
  }

  protected finish(next: Pick<PlainCommand, 'fed' | 'isAfterSuccess'> = {}): void {
    const { words, writes, reads, sets, uses } = this.now;
    if (words.length || writes.length || reads.length || sets.length || uses.length) this.parts.push(this.now);
    this.now = { ...emptyCommand(), ...next };
  }

  /** Reads commands that run first and leave their output in a word of this one. */
  protected nested(end: string): void {
    const outer = this.now;
    this.now = emptyCommand();
    this.parts.push('open');
    this.list(end);
    this.parts.push('close');
    this.now = outer;
  }

  protected redirect(word: () => Word): boolean {
    const found = this.take(/(?:\d+|[*&])?(>>|>\||>&|>|<<<|<<-?|<&|<>|<)/y);
    if (!found) return false;
    const operator = found[1];
    if ((operator === '>&' || operator === '<&') && this.take(/(?:\d+-?|-)(?=[\s;&|)]|$)/y)) return true;
    this.take(/[ \t]+/y);
    if (operator.startsWith('<<') && operator !== '<<<') {
      this.hereText(operator === '<<-');
      this.now.fed = 'text';
    } else if (operator === '<<<') {
      word();
      this.now.fed = 'text';
    } else if (operator === '<') this.now.reads.push(word());
    else this.now.writes.push(word());
    return true;
  }

  protected hereText(_isIndented: boolean): void { unclear(); }
}

const POSIX_SKIPPED = new Set(['if', 'then', 'elif', 'else', 'fi', 'while', 'until', 'do', 'done', 'time', '!', '{', '}']);
const POSIX_DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);
/** `src/{a,b}.ts` is two words. */
const POSIX_BRACES = /([\w./@%+:-]*)\{([\w./@%+-]*(?:,[\w./@%+-]*)+)\}([\w./@%+-]*(?:\*[\w.]*)?)(?=[\s;&|)]|$)/y;
const POSIX_UNCLEAR = new Set(['case', 'esac', 'function', 'select', 'coproc', 'alias', 'trap', 'enable', 'hash', 'bind', 'complete']);

class PosixReader extends LineReader {
  private hereTexts: Array<{ end: string; literal: boolean; indented: boolean }> = [];
  private isInBackticks = false;

  protected list(end?: string): void {
    this.finish();
    for (;;) {
      this.take(/(?:[ \t\r]|\\\r?\n)+/y);
      const char = this.next;
      if (!char) {
        if (end || this.hereTexts.length) unclear();
        break;
      }
      if (char === end) {
        if (this.hereTexts.length) unclear();
        this.at += 1;
        break;
      }
      const starts = this.now.words.length === 0 && this.now.sets.length === 0;
      if (char === '#') this.take(/[^\n]*/y);
      else if (char === '\n') {
        this.at += 1;
        this.finish();
        this.skipHereTexts();
      } else if (this.starts('&>') || /[<>]/.test(char) || /^\d+[<>]/.test(this.text.slice(this.at, this.at + 12))) {
        if (this.starts('<(') || this.starts('>(')) this.now.words.push(this.word());
        else this.redirect(() => this.word());
      } else if (this.starts('||') || this.starts('&&')) {
        this.at += 2;
        this.finish({ isAfterSuccess: char === '&' });
      } else if (char === '|') {
        this.take(/\|&?/y);
        this.finish({ fed: 'pipe' });
      } else if (this.starts(';;')) unclear();
      else if (char === ';' || char === '&') {
        this.at += 1;
        this.finish();
      } else if (char === '(') {
        if (!starts || this.starts('((')) unclear();
        this.at += 1;
        this.nested(')');
      } else if (char === ')') unclear();
      else if (this.now.words.length === 0) this.commandStart();
      else if (!POSIX_DECLARES.has(this.now.words[0] ?? '') || !this.setsVariable()) this.now.words.push(...this.words());
    }
    this.finish();
  }

  private setsVariable(): boolean {
    const set = this.take(/([A-Za-z_]\w*)\+?=/y);
    if (!set) return false;
    this.now.sets.push(set[1]);
    if (this.next === '(') unclear();
    if (!/^[\s;&|)]?$/.test(this.next)) this.word();
    return true;
  }

  private words(): Word[] {
    const braces = this.take(POSIX_BRACES);
    return braces ? braces[2].split(',').map((choice) => braces[1] + choice + braces[3]) : [this.word()];
  }

  private commandStart(): void {
    if (this.take(/\[\[(?=\s)/y)) {
      if (/[$<>]\(|`/.test(this.upTo(' ]]'))) unclear();
      return;
    }
    if (this.setsVariable()) return;
    const keyword = this.take(/[A-Za-z!{}]+(?=[\s;&|)]|$)/y)?.[0];
    if (!keyword) this.now.words.push(this.word());
    else if (POSIX_UNCLEAR.has(keyword)) unclear();
    else if (keyword === 'for') {
      const variable = this.take(/[ \t]+([A-Za-z_]\w*)(?:[ \t]+in\b)?/y);
      if (!variable) unclear();
      this.now.sets.push(variable![1]);
      while (!/^[;\n]?$/.test(this.next)) {
        if (!this.take(/[ \t]+/y)) this.now.reads.push(this.word());
      }
    } else if (!POSIX_SKIPPED.has(keyword)) this.now.words.push(keyword);
  }

  private word(): Word {
    let text = '';
    let known = true;
    let pattern = false;
    const unknown = () => { known = false; };
    const start = this.at;
    while (this.next && !/[\s;&|<>()]/.test(this.next)) {
      const char = this.next;
      if (char === '`' && this.isInBackticks) break;
      if (char === '\\') {
        const escaped = this.text[this.at + 1] ?? unclear();
        if (escaped !== '\n') text += escaped;
        this.at += 2;
      } else if (char === "'") {
        this.at += 1;
        text += this.upTo("'");
      } else if (char === '"') {
        this.at += 1;
        while (this.next !== '"') {
          if (!this.next) unclear();
          if (this.next === '\\' && /[$`"\\\n]/.test(this.text[this.at + 1] ?? '')) {
            text += this.text[this.at + 1];
            this.at += 2;
          } else if (this.next === '$' || this.next === '`') text = this.expansion(text, unknown);
          else {
            text += this.next;
            this.at += 1;
          }
        }
        this.at += 1;
      } else if (char === '$' || char === '`') text = this.expansion(text, unknown);
      else {
        if (char === '~' && this.at === start && !/^~(?:[/\s;&|<>()]|$)/.test(this.text.slice(this.at, this.at + 2))) unknown();
        if (char === '{' && !this.starts('{}')) unknown();
        if (/[*?[]/.test(char)) pattern = true;
        else if (pattern && char === '/') unknown();
        text += char;
        this.at += 1;
      }
    }
    if (this.at === start) {
      if (!this.starts('<(') && !this.starts('>(')) return unclear();
      this.at += 2;
      this.nested(')');
      return undefined;
    }
    if (this.next === '(') unclear();
    return known ? /^["']~/.test(this.text.slice(start, start + 2)) ? `./${text}` : text : undefined;
  }

  private expansion(before: string, unknown: () => void): string {
    if (this.take(/`/y)) {
      if (this.text.slice(this.at, this.text.indexOf('`', this.at)).includes('\\')) unclear();
      this.isInBackticks = true;
      this.nested('`');
      this.isInBackticks = false;
      unknown();
      return before;
    }
    if (this.take(/\$\(\(/y)) {
      if (/\$\(|`/.test(this.upTo('))'))) unclear();
      unknown();
      return before;
    }
    if (this.take(/\$\(/y)) {
      this.nested(')');
      unknown();
      return before;
    }
    if (this.take(/\$'/y)) {
      if (!this.take(/(?:[^'\\]|\\[\s\S])*'/y)) unclear();
      unknown();
      return before;
    }
    const named = this.take(/\$([A-Za-z_]\w*)/y) ?? this.take(/\$\{([A-Za-z_]\w*)\}/y);
    if (named) {
      this.now.uses.push(named[1]);
      if (!before && named[1] === 'HOME') return '~';
      if (!before && named[1] === 'PWD') return '.';
      unknown();
      return before;
    }
    if (this.take(/\$\{/y)) {
      const inside = this.upTo('}');
      if (/\$\(|`|\{|^!/.test(inside)) unclear();
      const name = /\w+/.exec(inside)?.[0] ?? '';
      this.now.uses.push(name);
      if (/^\w+:?=/.test(inside)) this.now.sets.push(name);
      unknown();
      return before;
    }
    if (this.take(/\$[?$!#@*\-0-9]/y)) {
      unknown();
      return before;
    }
    this.at += 1;
    return `${before}$`;
  }

  protected override hereText(indented: boolean): void {
    const literal = /['"\\]/.test(this.text.slice(this.at).split(/[\s;&|]/, 1)[0]);
    const end = this.word();
    if (!end) unclear();
    this.hereTexts.push({ end, literal, indented });
  }

  private skipHereTexts(): void {
    for (const { end, literal, indented } of this.hereTexts.splice(0)) {
      for (;;) {
        if (this.at >= this.text.length) unclear();
        const line = this.take(/[^\n]*\n?/y)![0];
        const content = line.replace(/\r?\n$/, '');
        if ((indented ? content.replace(/^\t+/, '') : content) === end) break;
        if (!literal && /\$\(|`/.test(line)) unclear();
      }
    }
  }
}

const POWERSHELL_SKIPPED = new Set(['if', 'elseif', 'else', 'while', 'foreach', 'for', 'do', 'until', 'try', 'catch', 'finally', 'begin', 'process', 'end', 'return', 'throw', 'exit', 'break', 'continue', 'in']);
const POWERSHELL_UNCLEAR = new Set(['switch', 'param', 'function', 'filter', 'class', 'enum', 'trap', 'data', 'workflow', 'configuration', 'dynamicparam', 'using', 'parallel', 'sequence']);
const POWERSHELL_VARIABLE = /\$(?:(\w+):)?(\w+|[?$^])|\$\{([^}`]+)\}/y;

class PowerShellReader extends LineReader {
  /** What is read is a value and starts no program. */
  private isValue = false;

  protected list(end?: string): void {
    this.begin();
    for (;;) {
      this.take(/(?:[ \t\r]|`\r?\n)+/y);
      const char = this.next;
      if (!char) {
        if (end) unclear();
        break;
      }
      if (char === end) {
        this.at += 1;
        break;
      }
      const starts = this.now.words.length === 0 && !this.isValue;
      if (this.starts('<#')) this.upTo('#>');
      else if (char === '#') this.take(/[^\n]*/y);
      else if (this.starts('||') || this.starts('&&')) {
        this.at += 2;
        this.begin({ isAfterSuccess: char === '&' });
      } else if (char === '|') {
        this.at += 1;
        this.begin({ fed: 'pipe' });
      } else if (char === ';' || char === '\n') {
        this.at += 1;
        this.begin();
      } else if (char === '&') {
        this.at += 1;
        if (!starts) this.begin();
        else if (!this.take(/[ \t]*(?=\{)/y)) {
          this.take(/[ \t]+/y);
          this.now.words.push(...this.words());
        }
      } else if (char === ')' || char === '}') unclear();
      else if (char === '{' && (starts || this.isValue)) {
        this.at += 1;
        this.nested('}');
        this.begin();
      } else if (this.isValue && this.take(/in(?=\s)/iy)) this.begin();
      else if (this.redirect(() => this.words()[0])) continue;
      else if (starts) this.commandStart();
      else {
        const words = this.words();
        if (!this.isValue) this.now.words.push(...words);
      }
    }
    this.begin();
  }

  private begin(next?: Pick<PlainCommand, 'fed' | 'isAfterSuccess'>): void {
    if (this.isValue) this.now.words = [];
    this.finish(next);
    this.isValue = false;
  }

  protected override nested(end: string): void {
    const wasValue = this.isValue;
    super.nested(end);
    this.isValue = wasValue;
  }

  private commandStart(): void {
    if (this.take(/\.(?=[ \t])/y)) {
      this.take(/[ \t]+/y);
      this.now.words.push('.', ...this.words());
      return;
    }
    const set = this.take(/(?:\[[\w.]+(?:\[\])?\]\s*)?\$(?:(\w+):)?(\w+)\s*(?:[-+*/]|\?\?)?=(?!=)/y);
    if (set) {
      if (this.isEnvironment(set[1])) this.now.sets.push(set[2]);
      this.begin();
      return;
    }
    if (/["'$(@[\d]/.test(this.next)) {
      this.isValue = true;
      this.words();
      return;
    }
    const keyword = this.take(/[A-Za-z]+(?=[\s({;]|$)/y)?.[0];
    if (!keyword) this.now.words.push(...this.words());
    else if (POWERSHELL_UNCLEAR.has(keyword.toLowerCase())) unclear();
    else if (!POWERSHELL_SKIPPED.has(keyword.toLowerCase())) this.now.words.push(keyword);
  }

  /** One argument. `a,b` are two of them. */
  private words(): Word[] {
    const words: Word[] = [];
    let text = '';
    let known = true;
    let pattern = false;
    const unknown = () => { known = false; };
    const start = this.at;
    while (this.next && !/[\s;|&)}>]/.test(this.next)) {
      const char = this.next;
      if (this.starts('--%') || this.starts('::')) unclear();
      if (this.take(/@'\r?\n/y)) {
        text += this.upTo("\n'@");
      } else if (this.take(/@"\r?\n/y)) {
        if (this.upTo('\n"@').includes('$(')) unclear();
        unknown();
      } else if (char === "'") {
        const quoted = this.take(/'((?:[^']|'')*)'/y);
        if (!quoted) unclear();
        text += quoted![1].replaceAll("''", "'");
      } else if (char === '"') {
        this.at += 1;
        text = this.quoted(text, unknown);
      } else if (char === '`') {
        text += this.text[this.at + 1] ?? '';
        this.at += 2;
      } else if (this.take(/[$@]?\(/y)) {
        this.nested(')');
        unknown();
        if (this.take(/(?:\.\w+|\[[\w$.-]*\])+/y) && this.next === '(') unclear();
      } else if (this.take(/@\{/y)) unclear();
      else if (this.take(/\{/y)) {
        this.nested('}');
        unknown();
      } else if (char === '$') {
        text = this.variable(text, unknown);
        if (this.take(/(?:\.\w+|\[[\w$.'"-]*\])+/y)) unknown();
        this.take(/\+\+|--/y);
        if (this.next === '(') unclear();
      } else if (char === ',') {
        words.push(known ? text : undefined);
        text = '';
        known = true;
        pattern = false;
        this.at += 1;
      } else {
        if (/[*?[]/.test(char)) pattern = true;
        else if (pattern && /[\\/]/.test(char)) unknown();
        text += char;
        this.at += 1;
      }
    }
    if (this.at === start) unclear();
    return [...words, known ? text : undefined];
  }

  private quoted(before: string, unknown: () => void): string {
    let text = before;
    while (this.next !== '"' || this.text[this.at + 1] === '"') {
      if (!this.next) unclear();
      if (this.next === '"') {
        text += '"';
        this.at += 2;
      } else if (this.next === '`') {
        text += this.text[this.at + 1] ?? unclear();
        this.at += 2;
      } else if (this.take(/\$\(/y)) {
        this.nested(')');
        unknown();
      } else if (this.next === '$') text = this.variable(text, unknown);
      else {
        text += this.next;
        this.at += 1;
      }
    }
    this.at += 1;
    return text;
  }

  /** `$env:PATH` is a variable of the system. `$function:ls` and `$alias:ls` would give a program another meaning. */
  private isEnvironment(drive: string | undefined): boolean {
    if (drive && !/^(env|global|local|script|private|using|variable)$/i.test(drive)) unclear();
    return drive?.toLowerCase() === 'env';
  }

  private variable(before: string, unknown: () => void): string {
    const found = this.take(POWERSHELL_VARIABLE);
    if (!found) {
      this.at += 1;
      return `${before}$`;
    }
    const [drive, name] = found[3] === undefined ? [found[1], found[2]] : /^(?:(\w+):)?([^:]*)$/.exec(found[3])?.slice(1) ?? unclear();
    const isEnvironment = this.isEnvironment(drive);
    if (isEnvironment) this.now.uses.push(name);
    if (!before && !drive && /^(null|true|false)$/i.test(name)) return `$${name.toLowerCase()}`;
    if (!before && (isEnvironment ? /^(HOME|USERPROFILE)$/i : /^HOME$/i).test(name)) return '~';
    if (!before && !drive && /^PWD$/i.test(name)) return '.';
    unknown();
    return before;
  }
}

class CmdReader extends LineReader {
  protected list(end?: string): void {
    this.finish();
    for (;;) {
      this.take(/[ \t\r,;=]+/y);
      const char = this.next;
      if (!char) {
        if (end) unclear();
        break;
      }
      if (char === end) {
        this.at += 1;
        break;
      }
      const starts = this.now.words.length === 0;
      if (this.starts('||') || this.starts('&&')) {
        this.at += 2;
        this.finish({ isAfterSuccess: char === '&' });
      } else if (char === '|') {
        this.at += 1;
        this.finish({ fed: 'pipe' });
      } else if (char === '&' || char === '\n') {
        this.at += 1;
        this.finish();
      } else if (char === '(') {
        if (!starts) unclear();
        this.at += 1;
        this.nested(')');
      } else if (char === ')') unclear();
      else if (this.redirect(() => this.word())) continue;
      else if (starts && this.take(/@/y)) continue;
      else if (starts && this.take(/rem\b[^\n]*/iy)) continue;
      else if (starts && this.take(/(?:if|for|call|start|goto|setlocal)\b/iy)) unclear();
      else if (starts && this.take(/set[ \t]+"?/iy)) {
        this.now.sets.push(this.take(/[^=&|\n"]*/y)![0].trim());
        if (/["^%]/.test(this.take(/[^&|\n]*/y)![0].replace(/"$/, ''))) unclear();
      } else this.now.words.push(this.word());
    }
    this.finish();
  }

  private word(): Word {
    let text = '';
    let known = true;
    let isQuoted = false;
    const start = this.at;
    while (this.next && (isQuoted || !/[\s,;=&|<>()]/.test(this.next))) {
      const char = this.next;
      if (char === '^' || (isQuoted && char === '\n')) unclear();
      const named = this.take(/%([^%\s]+)%/y);
      if (named) {
        this.now.uses.push(named[1]);
        if (!text && /^USERPROFILE$/i.test(named[1])) text = '~';
        else if (!text && /^CD$/i.test(named[1])) text = '.';
        else known = false;
        continue;
      }
      if (char === '"') isQuoted = !isQuoted;
      else text += char;
      this.at += 1;
    }
    if (this.at === start || isQuoted) unclear();
    return known ? text : undefined;
  }
}

const READERS = { posix: PosixReader, powershell: PowerShellReader, cmd: CmdReader };

/** The commands of a line in the order they run, or `undefined` when nobody can tell before it runs. */
export function readShellLine(line: string, grammar: ShellGrammar): LinePart[] | undefined {
  try {
    return new READERS[grammar](line).read();
  } catch (error) {
    if (error instanceof Unclear) return undefined;
    throw error;
  }
}
