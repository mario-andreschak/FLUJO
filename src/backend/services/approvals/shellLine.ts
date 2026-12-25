/**
 * What a line of shell text runs, read the way the shell that gets it reads it. Whatever is not certain makes the
 * whole line unclear: one question too many is safe, a hidden command is not.
 */

/** `posix` is `/bin/sh`, which may be bash or a smaller shell: what the two read in different ways is unclear there. */
export type ShellGrammar = 'posix' | 'bash' | 'powershell' | 'cmd';

export const isPosix = (grammar: ShellGrammar): boolean => grammar === 'posix' || grammar === 'bash';

/** A word as the program gets it. `undefined`: only the running shell knows it (a variable, the output of a command). */
export type Word = string | undefined;

/** Stands in a word behind the pattern of a folder: nobody knows here which folders it finds, or where they lead. */
export const SOME_FOLDER = '\0';

/** Stands in a word for the one the loop around it is at. */
const LOOP_WORD = '\u0001';

export interface PlainCommand {
  words: Word[];
  /** Files the shell itself writes or reads for it. */
  writes: Word[];
  reads: Word[];
  /** Names of the variables the line sets for it, and of those it uses. */
  sets: string[];
  uses: string[];
  /** Names of the variables it changes by itself, like `read`; `undefined` stands for any. */
  changes: Word[];
  /** The words of the loop it stands in, when it uses them: it runs once for each. */
  loop?: string[];
  /** Its input: the output of the command before it, or text that stands in the line. */
  fed?: 'pipe' | 'text';
  /** It only runs when the one before it went well. */
  isAfterSuccess?: boolean;
  /** The `&&` behind it may go on without it: it stood behind `||`, had to fail (`!`) or ran in a shell of its own. */
  isUncertain?: boolean;
}
type Beginning = Pick<PlainCommand, 'fed' | 'isAfterSuccess' | 'isUncertain'>;

/**
 * `open` and `close` hold what runs in a shell of its own: a change of folder in it ends with it. `block` and `loop` run
 * in the same shell up to their `end`: a block at most once, a loop any number of times.
 */
export type LinePart = PlainCommand | 'open' | 'close' | 'block' | 'loop' | 'end';

/** A word while it is read. */
interface OpenWord {
  text: string;
  isKnown: boolean;
}

class Unclear extends Error {}

function unclear(): never {
  throw new Unclear();
}

const emptyCommand = (): PlainCommand => ({ words: [], writes: [], reads: [], sets: [], uses: [], changes: [] });
const openWord = (): OpenWord => ({ text: '', isKnown: true });

/** Behind an option like `-o` a `-` is what a program prints. Here it is a file of that name. */
export const asFile = (word: Word): Word => (word === '-' ? './-' : word);

abstract class LineReader {
  readonly parts: LinePart[] = [];
  protected at = 0;
  protected now = emptyCommand();

  constructor(protected readonly text: string) {}

  /** Reads commands up to `end`, or to the end of the text. */
  protected abstract list(end?: string): void;

  /** Reads one argument, which can become several words. */
  protected abstract words(): Word[];

  protected word(): Word {
    const words = this.words();
    return words.length === 1 ? words[0] : undefined;
  }

  read(): LinePart[] {
    this.list();
    return this.parts;
  }

  protected get next(): string { return this.text[this.at] ?? ''; }

  protected starts(token: string): boolean { return this.text.startsWith(token, this.at); }

  /** What a sticky pattern finds right here. */
  protected see(pattern: RegExp): RegExpExecArray | undefined {
    pattern.lastIndex = this.at;
    return pattern.exec(this.text) ?? undefined;
  }

  protected take(pattern: RegExp): RegExpExecArray | undefined {
    const found = this.see(pattern);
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

  protected finish(next: Beginning = {}): void {
    const { words, writes, reads, sets, uses } = this.now;
    if (words.length || writes.length || reads.length || sets.length || uses.length) this.parts.push(this.now);
    this.now = { ...emptyCommand(), ...next };
  }

  /** What begins behind `&&` or `||`. */
  protected behind(sign: string): Beginning { return sign === '&' ? { isAfterSuccess: !this.now.isUncertain } : { isUncertain: true }; }

  /** The commands inside this one begin where it would. */
  protected begins(): PlainCommand { return { ...emptyCommand(), isAfterSuccess: this.now.isAfterSuccess }; }

  /** Reads commands that run first and leave their output in a word of this one, or a group of them. */
  protected nested(end: string, kind: 'open' | 'block' | 'loop' = 'open'): void {
    const outer = this.now;
    this.parts.push(this.begins(), kind);
    this.now = emptyCommand();
    this.list(end);
    this.parts.push(kind === 'open' ? 'close' : 'end');
    this.now = outer;
  }

  protected skipSpace(): void { this.take(/[ \t]+/y); }

  protected redirect(): boolean {
    const found = this.take(/(?:\d+|[*&])?(>>|>\||>&|>|<<<|<<-?|<&|<>|<)/y);
    if (!found) return false;
    const operator = found[1];
    if ((operator === '>&' || operator === '<&') && this.take(/(?:\d+-?|-)(?=[\s;&|)]|$)/y)) return true;
    this.skipSpace();
    if (operator.startsWith('<<') && operator !== '<<<') {
      this.hereText(operator === '<<-');
      this.now.fed = 'text';
    } else if (operator === '<<<') {
      this.word();
      this.now.fed = 'text';
    } else if (operator === '<') this.now.reads.push(this.word());
    else this.now.writes.push(asFile(this.word()));
    return true;
  }

  protected hereText(_isIndented: boolean): void { unclear(); }
}

const POSIX_SKIPPED = new Set(['then', 'elif', 'else', 'do', 'time']);
/** What a block or a loop begins with, and the word that ends it. */
const POSIX_BLOCKS = new Map([['{', '}'], ['if', 'fi'], ['while', 'done'], ['until', 'done']]);
const POSIX_BLOCK_ENDS = new Set(['}', 'fi', 'done']);
const POSIX_DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);
/** Commands of the shell itself that take the name of a variable. */
const POSIX_TAKES_NAMES = new Set([...POSIX_DECLARES, 'read', 'readarray', 'mapfile', 'printf', 'getopts', 'unset', 'wait', 'test', '[']);
/** The shell writes these by itself. */
const POSIX_SET_BY_SHELL = /^(_|REPLY|OPT\w+|MAPFILE|DIRSTACK|BASH\w*)$/;
/** Looking up `a[$(x)]` runs `x`, also when quotes hid it until then. */
const SUBSCRIPT_RUNS = /\[[^\]]*(\$\(|`)/;
/** `src/{a,b}.ts` is two words. */
const POSIX_BRACES = /((?:~(?=\/))?[\w./@%+:-]*)\{([\w./@%+-]*(?:,[\w./@%+-]*)+)\}([\w./@%+-]*(?:\*[\w.]*)?)(?=[\s;&|)]|$)/y;
const POSIX_UNCLEAR = new Set(['case', 'esac', 'function', 'select', 'coproc', 'alias', 'trap', 'enable', 'hash', 'bind', 'complete']);
/** `${name:-text}` and the like, without anything in it that runs or quotes. */
const POSIX_PARAMETER = /^#?(\w+|[@*])(?:\[[\w@*]+\])?(?:(:?=)|[:#%/^,+?-])?(?:[^{}'"`\\$<>()]|\$\w)*$/;
/** Calculating with a variable runs what stands in brackets in it. */
const CALCULATED = /\$\(|`/;
/** `$HOME/x` lies in the home folder, `${HOME}2` beside it. */
const POSIX_FOLDER_ENDS = /"?(?=[/\s;&|()<>]|$)/y;
/** A line that goes on in the middle of a sign: bash puts the two halves together before it reads them. */
const POSIX_SPLIT_SIGN = /[$<(]\\\n|[>&|;]\\\n[>&|;(]/;
const ARITHMETIC = /^[\w\s+*/%<>=!&|?:,.$-]*$/;

/** The variables a command of the shell changes because it is given their names; `undefined` stands for any. */
function changedBy(words: Word[]): Word[] {
  if (words.length === 0) return [];
  const from = words.findIndex((word, index) => word !== 'command' && word !== 'builtin' && (index === 0 || !word?.startsWith('-')));
  const [program, ...args] = words.slice(from);
  if (program === undefined || ['eval', 'source', '.'].includes(program)) return [undefined];
  if (!POSIX_TAKES_NAMES.has(program)) return [];
  if (args.some((word) => SUBSCRIPT_RUNS.test(word ?? ''))) unclear();
  const nameIn = (word: string) => /^\w*/.exec(word)![0];
  if (program === 'printf') return args[0]?.startsWith('-v') ? [args[0] === '-v' ? args[1] && nameIn(args[1]) : nameIn(args[0].slice(2))] : [];
  if (program === 'test' || program === '[') return [];
  return args.flatMap((word): Word[] => {
    // `-a` is followed by a name, `-n` gives a variable a second one.
    if (word === undefined || /^-\w*[an]/.test(word)) return [undefined];
    return word.startsWith('-') || (POSIX_DECLARES.has(program) && !word.includes('=')) ? [] : [nameIn(word)];
  });
}

class PosixReader extends LineReader {
  private hereTexts: Array<{ end: string; literal: boolean; indented: boolean }> = [];
  /** What the loops of the line put into their variables. */
  private readonly loops = new Map<string, string[]>();
  /** The blocks that are open here: the word each ends with, and the command that holds the files of the whole block. */
  private blocks: Array<{ closer: string; opening: PlainCommand }> = [];

  /** `isSteady`: nothing in the line changes the variable but its loop. */
  constructor(text: string, private readonly grammar: ShellGrammar, private readonly isSteady: (name: string) => boolean = () => false) {
    super(text);
  }

  protected override skipSpace(): void { this.take(/(?:[ \t]|\\\n)+/y); }

  protected list(end?: string): void {
    if (this.hereTexts.length) unclear();
    this.finish();
    for (;;) {
      this.skipSpace();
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
      } else if (this.isAtRedirect()) {
        if (this.starts('<(') || this.starts('>(')) this.now.words.push(this.word());
        else this.redirect();
      } else if (this.starts('||') || this.starts('&&')) {
        this.at += 2;
        this.finish(this.behind(char));
      } else if (char === '|') {
        this.take(/\|&?/y);
        this.finish({ fed: 'pipe', isUncertain: true });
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
    if (this.blocks.length) unclear();
    this.finish();
  }

  protected override nested(end: string): void {
    const outer = this.blocks;
    this.blocks = [];
    super.nested(end);
    this.blocks = outer;
  }

  protected override finish(next?: Beginning): void {
    this.now.changes.push(...changedBy(this.now.words));
    super.finish(next);
  }

  private isAtRedirect(): boolean { return this.starts('&>') || this.see(/\d*[<>]/y) !== undefined; }

  protected override redirect(): boolean {
    const isBoth = this.starts('&>');
    const isCopy = this.see(/\d*[<>]&/y);
    const found = super.redirect();
    // Behind `>&` bash reads the word twice, the second time also what quotes held.
    if (isCopy && /[$`'"\\]/.test(this.now.writes.at(-1) ?? '')) unclear();
    if (isBoth && this.grammar !== 'bash') {
      // To a smaller shell this `&` ends the command, and the file belongs to the next one.
      if (!this.see(/[ \t]*(?:[;&|\n)]|$)/y)) unclear();
      const { writes } = this.now;
      this.finish();
      this.now.writes.push(...writes.slice(-1));
    }
    return found;
  }

  private setsVariable(): boolean {
    const set = this.take(/([A-Za-z_]\w*)\+?=/y);
    if (!set) return false;
    this.now.sets.push(set[1]);
    if (this.next === '(') unclear();
    if (!/^[\s;&|)]?$/.test(this.next) && CALCULATED.test(this.word() ?? '')) unclear();
    return true;
  }

  private commandStart(): void {
    // Behind `x=1` or `>file` the shell knows no words of its own any more.
    const { sets, reads, writes } = this.now;
    const mayBeKeyword = sets.length + reads.length + writes.length === 0;
    if (mayBeKeyword && this.take(/\[\[(?=[ \t\n])/y)) return this.test();
    if (this.setsVariable()) return;
    const keyword = mayBeKeyword && this.take(/[A-Za-z!{}]+(?=[\s;&|)]|$)/y)?.[0];
    if (!keyword) this.now.words.push(this.word());
    else if (POSIX_UNCLEAR.has(keyword)) unclear();
    else if (keyword === 'for') this.loop();
    else if (POSIX_BLOCKS.has(keyword)) this.opens(POSIX_BLOCKS.get(keyword)!);
    else if (POSIX_BLOCK_ENDS.has(keyword)) this.closes(keyword);
    else if (keyword === '!') this.now.isUncertain = true;
    else if (!POSIX_SKIPPED.has(keyword)) this.now.words.push(keyword);
  }

  private opens(closer: string): void {
    this.parts.push(this.now, closer === 'done' ? 'loop' : 'block');
    this.blocks.push({ closer, opening: this.now });
    this.now = emptyCommand();
  }

  private closes(keyword: string): void {
    const block = this.blocks.pop();
    if (block?.closer !== keyword) unclear();
    this.parts.push('end');
    // The files behind a block are opened before it runs.
    for (this.skipSpace(); this.isAtRedirect(); this.skipSpace()) this.redirect();
    const { reads, writes, loop } = this.now;
    Object.assign(block.opening, { reads, writes, loop });
    this.now = emptyCommand();
  }

  /** `[[ … ]]` only compares; what stands in brackets in it runs. To a smaller shell `&&` and `||` end it. */
  private test(): void {
    const between = this.grammar === 'bash' ? /[ \t\n]+|&&|\|\|/y : /[ \t]+/y;
    while (!this.take(/[ \t\n]+\]\](?=[\s;&|)]|$)/y)) {
      if (!this.take(between) && this.words().some((word) => CALCULATED.test(word ?? ''))) unclear();
    }
    this.now.uses = [];
    this.now.loop = undefined;
  }

  private loop(): void {
    const [, name] = this.take(/[ \t]+([A-Za-z_]\w*)(?:[ \t]+in(?=[\s;])|[ \t]*(?=[;\n]))/y) ?? unclear();
    this.now.sets.push(name);
    const words: Word[] = [];
    while (!/^[;\n]?$/.test(this.next)) {
      if (!this.take(/(?:[ \t]|\\\n)+/y)) words.push(...this.words());
    }
    if (words.some((word) => CALCULATED.test(word ?? ''))) unclear();
    if (this.isSteady(name) && !POSIX_SET_BY_SHELL.test(name) && words.length > 0 && words.every((word) => word && !/\s|\u0001/.test(word))) this.loops.set(name, words as string[]);
    this.now.loop = undefined;
    this.opens('done');
  }

  protected words(): Word[] {
    const braces = this.take(POSIX_BRACES);
    if (braces) return braces[2].split(',').map((choice) => braces[1] + choice + braces[3]).filter(Boolean);
    if (this.take(/[<>]\(/y)) {
      this.nested(')');
      if (!/^[\s;&|<>)]?$/.test(this.next)) unclear();
      return ['/dev/fd/63'];
    }
    const word = openWord();
    let isPattern = false;
    const start = this.at;
    while (this.next && !/[\s;&|<>()]/.test(this.next)) {
      const char = this.next;
      if (isPattern && /['"\\$`]/.test(char)) word.isKnown = false;
      if (char === '\\') {
        const escaped = this.text[this.at + 1] ?? unclear();
        if (escaped !== '\n') word.text += escaped;
        this.at += 2;
      } else if (char === "'") {
        this.at += 1;
        word.text += this.upTo("'");
      } else if (char === '"') this.quoted(word);
      else if (char === '$' || char === '`') this.expansion(word, false);
      else {
        if (char === '~' && this.at === start && !this.see(/~(?=[/\s;&|<>()]|$)/y)) word.isKnown = false;
        if (char === '{' && !this.starts('{}')) word.isKnown = false;
        if (/[*?[]/.test(char)) isPattern = true;
        else if (isPattern && char === '/') word.text += SOME_FOLDER;
        word.text += char;
        this.at += 1;
      }
    }
    if (this.at === start || this.next === '(') unclear();
    if (!word.isKnown) return [undefined];
    return [/["']~/y.test(this.text.slice(start, start + 2)) ? `./${word.text}` : word.text];
  }

  private quoted(word: OpenWord): void {
    this.at += 1;
    while (this.next !== '"') {
      const escaped = this.take(/\\([$`"\\\n])/y);
      if (escaped) word.text += escaped[1].trim();
      else if (this.next === '$' || this.next === '`') this.expansion(word, true);
      else {
        word.text += this.next || unclear();
        this.at += 1;
      }
    }
    this.at += 1;
  }

  /** What stands behind `$`, or in backticks. */
  private expansion(word: OpenWord, isQuoted: boolean): void {
    const named = this.take(/\$([A-Za-z_]\w*)/y) ?? this.take(/\$\{([A-Za-z_]\w*)\}/y);
    if (named) return this.variable(word, named[1]);
    if (this.take(/`/y)) {
      const inside = this.upTo('`');
      if (inside.includes('\\')) unclear();
      this.parts.push(this.begins(), 'open', ...new PosixReader(inside, this.grammar, this.isSteady).read(), 'close');
    } else if (this.take(/\$\(\(/y)) {
      if (!ARITHMETIC.test(this.upTo('))'))) unclear();
    } else if (this.take(/\$\(/y)) this.nested(')');
    else if (this.take(/\$\{/y)) {
      const [, name, assigns] = POSIX_PARAMETER.exec(this.upTo('}')) ?? unclear();
      this.now.uses.push(name);
      if (assigns) this.now.sets.push(name);
    } else if (!isQuoted && this.take(/\$'/y)) {
      const [text] = this.take(/(?:[^'\\]|\\[\s\S])*'/y) ?? unclear();
      // To a smaller shell the first quote ends it.
      if (this.grammar !== 'bash' && text.indexOf("'") < text.length - 1) unclear();
    } else if (!this.take(/\$[?$!#@*\-0-9]/y)) {
      this.at += 1;
      if (this.next === '[') unclear();
      if (isQuoted || this.next !== '"') word.text += '$';
      return;
    }
    word.isKnown = false;
  }

  private variable(word: OpenWord, name: string): void {
    this.now.uses.push(name);
    const words = this.loops.get(name);
    if (words && (this.now.loop ?? words) === words) {
      this.now.loop = words;
      word.text += LOOP_WORD;
    } else if (!word.text && /^(HOME|PWD)$/.test(name) && this.see(POSIX_FOLDER_ENDS)) word.text = name === 'HOME' ? '~' : '.';
    else word.isKnown = false;
  }

  protected override hereText(indented: boolean): void {
    const from = this.at;
    const end = this.word();
    if (!end) unclear();
    const literal = /['"]|\\[^\n]/.test(this.text.slice(from, this.at));
    this.hereTexts.push({ end, literal, indented });
  }

  private skipHereTexts(): void {
    for (const { end, literal, indented } of this.hereTexts.splice(0)) {
      for (;;) {
        if (this.at >= this.text.length) unclear();
        const content = this.take(/([^\n]*)\n?/y)![1];
        if ((indented ? content.replace(/^\t+/, '') : content) === end) break;
        if (!literal && /\$\(|`|\\$/.test(content)) unclear();
      }
    }
  }
}

const POWERSHELL_SKIPPED = new Set(['if', 'elseif', 'else', 'try', 'catch', 'finally', 'begin', 'end', 'return', 'throw', 'exit', 'break', 'continue']);
const POWERSHELL_LOOPS = new Set(['while', 'foreach', 'for', 'do', 'until', 'process']);
const POWERSHELL_UNCLEAR = new Set(['switch', 'param', 'function', 'filter', 'class', 'enum', 'trap', 'data', 'workflow', 'configuration', 'dynamicparam', 'using', 'parallel', 'sequence']);
const POWERSHELL_VARIABLE = /\$(?:(\w+):)?(\w+|[?$^])|\$\{([^}`]+)\}/y;
/** PowerShell takes the curly quotes of a text program for the straight ones. */
const POWERSHELL_LITERAL = /['‘-‛]((?:[^'‘-‛]|['‘-‛]{2})*)['‘-‛](?!['‘-‛])/y;
const POWERSHELL_LITERAL_LINES = /@['‘-‛][ \t]*\n(?:([\s\S]*?)\n)??['‘-‛]@/y;
const POWERSHELL_FOLDER_ENDS = /["“-„]?(?=[\\/\s;|&)},>]|$)/y;
const POWERSHELL_FILLED_LINES = /@["“-„][ \t]*\n(?:([\s\S]*?)\n)??["“-„]@/y;
const POWERSHELL_NUMBER = String.raw`\d+(?:\.\d+)?(?:[kmgtp]b)?(?=\.\.|[^\w.]|$)`;
const POWERSHELL_VALUE_START = new RegExp(String.raw`["“-„'‘-‛$(@[!+,-]|${POWERSHELL_NUMBER}`, 'iy');
/** Numbers, operators, the names of simple types, and a property that is not called. */
const POWERSHELL_VALUE_PIECE = new RegExp(String.raw`${POWERSHELL_NUMBER}|\[(?:string|int|long|double|decimal|bool|char|datetime|timespan|version|array)(?:\[\])?\]|-[a-z]+\b|\.\.|\.[a-z_]\w*(?![\w({])|[-+*/%,!\[\]]`, 'iy');

class PowerShellReader extends LineReader {
  /** What is read is a value, and where it began: only brackets in it, or an assignment, run something. */
  private valueFrom: number | undefined;
  /** What stands behind a loop counts as a part of it. */
  private isLooping = false;

  protected list(end?: string): void {
    this.begin();
    for (;;) {
      this.take(/(?:[ \t]|`\n)+/y);
      const char = this.next;
      if (!char) {
        if (end) unclear();
        break;
      }
      if (char === end) {
        this.at += 1;
        break;
      }
      const isValue = this.valueFrom !== undefined;
      const starts = this.now.words.length === 0 && !isValue;
      if (this.starts('<#')) this.upTo('#>');
      else if (char === '#') this.take(/[^\n]*/y);
      else if (this.starts('||') || this.starts('&&')) {
        this.at += 2;
        this.begin(this.behind(char));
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
      else if (char === '{' && (starts || isValue)) {
        this.at += 1;
        this.nested('}', 'block');
        this.begin();
      } else if (this.redirect()) continue;
      else if (isValue) this.valuePiece();
      else if (starts) this.commandStart();
      else this.now.words.push(...this.words());
    }
    this.begin();
    if (this.isLooping) this.parts.push('end');
  }

  private begin(next?: Beginning): void {
    this.finish(next);
    this.valueFrom = undefined;
  }

  /** Brackets of every kind run in the same shell here. */
  protected override nested(end: string, kind: 'block' | 'loop' = 'block'): void {
    const { valueFrom, isLooping } = this;
    this.isLooping = false;
    super.nested(end, kind);
    this.valueFrom = valueFrom;
    this.isLooping = isLooping;
  }

  private commandStart(): void {
    if (this.take(/\.(?=[ \t])/y)) {
      this.take(/[ \t]+/y);
      this.now.words.push('.', ...this.words());
      return;
    }
    if (this.see(POWERSHELL_VALUE_START)) {
      this.valueFrom = this.at;
      return;
    }
    const keyword = this.take(/[A-Za-z]+(?=[\s({;]|$)/y)?.[0];
    if (!keyword) this.now.words.push(...this.words());
    else if (POWERSHELL_UNCLEAR.has(keyword.toLowerCase())) unclear();
    else if (POWERSHELL_LOOPS.has(keyword.toLowerCase())) {
      if (!this.isLooping) this.parts.push(this.begins(), 'loop');
      this.isLooping = true;
    } else if (!POWERSHELL_SKIPPED.has(keyword.toLowerCase())) this.now.words.push(keyword);
  }

  private valuePiece(): void {
    if (this.take(/(?:[-+*/%]|\?\?)?=|in(?=[\s($@'"\d])/iy)) this.assigns();
    else if (this.take(POWERSHELL_VALUE_PIECE) || this.quotedText(openWord())) return;
    else if (this.take(/[$@]?\(/y)) this.nested(')');
    else if (this.see(POWERSHELL_VARIABLE)) this.variable(openWord());
    else unclear();
  }

  /** What stands right of an assignment, or what a loop goes through, can be a program again. */
  private assigns(): void {
    if (/pwd|psdefault/i.test(this.text.slice(this.valueFrom, this.at))) unclear();
    this.now.sets = this.now.uses;
    this.now.uses = [];
    this.begin();
  }

  /** `a,b` are two words. */
  protected words(): Word[] {
    const words: Word[] = [];
    let word = openWord();
    let start = this.at;
    while (this.next && !/[\s;|&)}>]/.test(this.next) && !this.starts('`\n')) {
      const char = this.next;
      const isFirst = this.at === start;
      // `-Path.env` is `-Path .env`.
      if (/[.[]/.test(char) && /^-[A-Za-z_?][^.[]*$/.test(word.text)) {
        words.push(this.known(word));
        word = openWord();
      }
      if (this.starts('--%') || this.starts('::') || /[<–—―]/.test(char) || (!isFirst && this.see(/@['‘-‛"“-„]/y))) unclear();
      if (this.quotedText(word)) {
        // A word that starts with a quote ends with it.
        if (isFirst && !/^[\s;|&)}>,]?$/.test(this.next)) unclear();
      } else if (char === '`') {
        if (isFirst && /\s/.test(this.text[this.at + 1])) unclear();
        this.escaped(word);
      } else if (this.take(/[$@]?\(/y)) {
        this.nested(')');
        this.member(word);
      } else if (this.starts('@{')) unclear();
      else if (isFirst && this.take(/@\w+(?=[\s;|&)},]|$)/y)) word.isKnown = false;
      else if (this.take(/\{/y)) {
        this.nested('}', 'loop');
        word.isKnown = false;
      } else if (char === '$') {
        this.variable(word);
        if (/[.[]/.test(this.next)) this.member(word);
      } else if (this.take(/,\s*/y)) {
        words.push(this.known(word));
        word = openWord();
        start = this.at;
      } else {
        word.text += char;
        this.at += 1;
      }
    }
    if (this.at === start || this.starts('`\n')) unclear();
    return [...words, this.known(word)];
  }

  /** Here a pattern is one in quotes too. */
  private known({ text, isKnown }: OpenWord): Word {
    if (!isKnown) return undefined;
    return text.replace(/[^\\/]+/g, (step, at: number) => (/[*?[]/.test(step) && at + step.length < text.length ? step + SOME_FOLDER : step));
  }

  /** A property of a value. Calling one can do anything. */
  private member(word: OpenWord): void {
    word.isKnown = false;
    this.take(/(?:\.\w+|\[[\w$.'"-]*\])+/y);
    if (/[({]/.test(this.next)) unclear();
  }

  /** `` `t `` and the like stand for a character of their own. */
  private escaped(word: OpenWord): void {
    const char = this.text[this.at + 1] ?? unclear();
    if (/\w/.test(char)) word.isKnown = false;
    word.text += char;
    this.at += 2;
  }

  private quotedText(word: OpenWord): boolean {
    const literal = this.take(POWERSHELL_LITERAL);
    if (literal) word.text += literal[1].replace(/['‘-‛](['‘-‛])/g, '$1');
    const lines = literal ?? this.take(POWERSHELL_LITERAL_LINES);
    if (lines) {
      if (!literal) word.text += lines[1] ?? '';
      return true;
    }
    const filled = this.take(POWERSHELL_FILLED_LINES);
    if (filled) {
      if (/\$\(|env:/i.test(filled[1] ?? '')) unclear();
      word.isKnown = false;
      return true;
    }
    if (/['‘-‛]/.test(this.next)) unclear();
    if (!/["“-„]/.test(this.next)) return false;
    this.at += 1;
    while (!this.take(/["“-„](?!["“-„])/y)) {
      const doubled = this.take(/["“-„]{2}/y);
      if (doubled) word.text += doubled[0][1];
      else if (this.next === '`') this.escaped(word);
      else if (this.take(/\$\(/y)) {
        this.nested(')');
        word.isKnown = false;
      } else if (this.next === '$') this.variable(word);
      else {
        word.text += this.next || unclear();
        this.at += 1;
      }
    }
    return true;
  }

  private variable(word: OpenWord): void {
    const found = this.take(POWERSHELL_VARIABLE);
    if (!found) {
      this.at += 1;
      word.text += '$';
      return;
    }
    const [drive, name] = found[3] === undefined ? [found[1], found[2]] : /^(?:(\w+):)?([^:]*)$/.exec(found[3])?.slice(1) ?? unclear();
    // `$function:ls` and `$alias:ls` would give a program another meaning.
    if (drive && !/^(env|global|local|script|private|using|variable)$/i.test(drive)) unclear();
    const isEnvironment = drive?.toLowerCase() === 'env';
    if (isEnvironment) this.now.uses.push(name);
    if (word.text) word.isKnown = false;
    else if (!drive && /^(null|true|false)$/i.test(name)) word.text = `$${name.toLowerCase()}`;
    else if (!this.see(POWERSHELL_FOLDER_ENDS)) word.isKnown = false;
    else if ((isEnvironment ? /^(HOME|USERPROFILE)$/i : /^HOME$/i).test(name)) word.text = '~';
    else if (!drive && /^PWD$/i.test(name)) word.text = '.';
    else word.isKnown = false;
  }
}

/** `del/q x` and `cd..`: the name of a command of cmd ends here. */
const CMD_BUILT_IN = /(?:cd|chdir|del|erase|rd|rmdir|md|mkdir|ren|rename|copy|move|type|dir|echo|pushd|popd|mklink|set)(?=[/\\.:+])/iy;
const CMD_FOLDER_ENDS = /"?(?=[\\/\s,;=&|<>()]|$)/y;

class CmdReader extends LineReader {
  protected list(end?: string): void {
    this.finish();
    for (;;) {
      this.take(/[ \t,;=]+/y);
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
        this.finish(this.behind(char));
      } else if (char === '|') {
        this.at += 1;
        this.finish({ fed: 'pipe', isUncertain: true });
      } else if (char === '&' || char === '\n') {
        this.at += 1;
        this.finish();
      } else if (char === '(') {
        if (!starts) unclear();
        this.at += 1;
        this.nested(')', 'block');
      } else if (char === ')') unclear();
      else if (this.redirect()) continue;
      else if (starts && this.take(/@/y)) continue;
      else if (starts && this.take(/rem\b[^\n]*/iy)) continue;
      else if (starts && this.take(/(?:if|for|call|start|goto|setlocal)\b/iy)) unclear();
      else if (starts && this.take(/set[ \t]+"?/iy)) this.setsVariable();
      else if (starts && this.see(CMD_BUILT_IN)) this.now.words.push(this.take(CMD_BUILT_IN)![0]);
      else this.now.words.push(this.word());
    }
    this.finish();
  }

  /** `set NAME` shows every variable that begins like this. */
  private setsVariable(): void {
    const name = this.take(/[^=&|<>\n"]*/y)![0].trim();
    if (name.startsWith('/')) unclear();
    if (this.next !== '=') this.now.words.push('set', name);
    else {
      this.now.sets.push(name);
      if (/["^%]/.test(this.take(/[^&|<>\n]*/y)![0].replace(/"\s*$/, ''))) unclear();
    }
  }

  protected words(): Word[] {
    const word = openWord();
    let isQuoted = false;
    const start = this.at;
    while (this.next && (isQuoted || !/[\s,;=&|<>()]/.test(this.next))) {
      const char = this.next;
      if (char === '^' || (isQuoted && char === '\n')) unclear();
      const named = this.take(/%([^%\s:]+)(?::[^%\n]*)?%/y);
      if (named) {
        this.now.uses.push(named[1]);
        const isFolder = !word.text && this.see(CMD_FOLDER_ENDS);
        if (isFolder && /^%USERPROFILE%$/i.test(named[0])) word.text = '~';
        else if (isFolder && /^%CD%$/i.test(named[0])) word.text = '.';
        else word.isKnown = false;
        continue;
      }
      if (char === '"') isQuoted = !isQuoted;
      else word.text += char;
      this.at += 1;
    }
    if (this.at === start || isQuoted) unclear();
    return [word.isKnown ? word.text : undefined];
  }
}

/** Reads the line once more when it has loops: only now is it known which variables nothing but their loop changes. */
function readPosix(text: string, grammar: ShellGrammar): LinePart[] {
  const parts = new PosixReader(text, grammar).read();
  if (!parts.includes('loop')) return parts;
  const times = new Map<Word, number>();
  for (const part of parts) {
    if (typeof part !== 'string') for (const name of [...part.sets, ...part.changes]) times.set(name, (times.get(name) ?? 0) + 1);
  }
  return new PosixReader(text, grammar, (name) => !times.has(undefined) && times.get(name) === 1).read();
}

/** The commands of a line in the order they run, or `undefined` when nobody can tell before it runs. */
export function readShellLine(line: string, grammar: ShellGrammar): LinePart[] | undefined {
  // To bash a carriage return is a letter like any other; to the other two it ends a line.
  const text = isPosix(grammar) ? line : line.replace(/\r\n?/g, '\n');
  if (/[^\P{Cc}\t\n]/u.test(text) || (isPosix(grammar) && POSIX_SPLIT_SIGN.test(text))) return undefined;
  try {
    return isPosix(grammar) ? readPosix(text, grammar) : new (grammar === 'cmd' ? CmdReader : PowerShellReader)(text).read();
  } catch (error) {
    // Brackets in brackets in brackets: too deep to follow.
    if (error instanceof Unclear || error instanceof RangeError) return undefined;
    throw error;
  }
}

/** A command as it runs in each turn of the loop it stands in. */
export function turnsOf(command: PlainCommand): Array<Pick<PlainCommand, 'words' | 'reads' | 'writes'>> {
  return command.loop?.map((turn) => {
    const inTurn = (word: Word): Word => word?.replaceAll(LOOP_WORD, (_sign, at: number) =>
      turn + (/[*?[]/.test(turn) && word.includes('/', at) ? SOME_FOLDER : ''));
    return { words: command.words.map(inTurn), reads: command.reads.map(inTurn), writes: command.writes.map(inTurn) };
  }) ?? [command];
}
