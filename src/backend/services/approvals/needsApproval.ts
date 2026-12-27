// Whether a person has to say yes before a tool runs. The rules are the same for every AI, helper, agent with memory
// and automation (docs/architecture/approval-levels.md).
import path from 'node:path';
import { flujoToolIsAbout, whatFlujoToolDoes } from '@/shared/flujoTools';
import type { LostFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { stricterLevel, type ApprovalLevel, type AskedCall, type AskedKind, type PermissionScope } from '@/shared/types/approval';
import type { FileFate } from '@/shared/types/earlierFiles';
import { changesWhatRuns, HOLDS_VARIABLES, lastingPattern, lineEffects, type Effect } from './commandRules';
import { SOME_FOLDER, type ShellGrammar, type Word } from './shellLine';

/** What is about to happen, whichever AI or program asks for it. */
export interface ToolAction {
  tool: string;
  /** The app's id; FLUJO's own tools have none. */
  app?: string;
  /** What FLUJO knows about it: its own tool, one of its own apps, or an app of somebody else. */
  kind: 'own' | 'files' | 'shell' | 'browser' | 'flujo' | 'app';
  readOnly?: boolean;
  destructive?: boolean;
  args: Record<string, unknown>;
}

/** Where the chat works, on the computer the tool runs on. */
export interface ChatPlace {
  /** The folder the chat may change without a question, as the disk spells it. */
  folder?: string;
  /** Where FLUJO keeps its settings, these permissions and its own apps. */
  keptByFlujo: string[];
  /** Where relative paths begin. */
  start: string;
  home: string;
  isWindows: boolean;
  /** Where a path really leads once every link is followed; `undefined` when nobody can tell. */
  leadsTo(file: string): Promise<string | undefined>;
  exists(file: string): Promise<boolean>;
  /** The names of the folders in a folder, and of the links, which may lead to one; `undefined` when nobody can tell. */
  foldersIn(folder: string): Promise<string[] | undefined>;
  /** Of what is about to be deleted, what FLUJO could not bring back. */
  goneForGood(files: TouchedFiles['files']): Promise<LostFiles | undefined>;
  /** The port FLUJO itself answers on. */
  ownPort?: string;
}

export interface Question extends Pick<AskedCall, 'about' | 'lost'> {
  reason: AskedKind;
  /** What of it can be allowed for good. Missing: it is asked every time. */
  lasting?: { only?: string };
}

export interface Decision {
  ask: boolean;
  question?: Question;
  /** The person allowed it for good, but the tool is another one now. */
  isChanged?: boolean;
  /** This computer asks, whatever the chat says. */
  isDemanded?: boolean;
}

/** Asking the person, looking for tools, reading lists and what FLUJO keeps of this chat, and waiting for a tool. */
const NEVER_ASKED = new Set([
  'question', 'todo', 'report_problem', 'read_resource', 'list_mcp_resources', 'load_mcp_skill', 'search_tools', 'register_tools', 'wait_tool_call',
  'subflow_list', 'subflow_wait', 'subflow_task_get', 'team_status',
]);
const SHELL_WAITS = new Set(['status', 'wait', 'sleep']);
/** Looks at what the chat's own programs do, or ends one of them. */
const SHELL_LOOKS = new Set(['shell_info', 'list_sessions', 'terminal_list', 'terminal_read', 'terminal_resize', 'terminal_close', 'kill', 'release_owner']);

const SHELL_RUNS = new Set(['run', 'start', 'open_terminal']);
const SHELL_TYPES = new Set(['write_stdin', 'terminal_write']);
const BROWSER_LOOKS = /^browser_(open|navigate|back|forward|reload|snapshot|scroll|screenshot|capture_\w+|record_\w+|list_sessions|diagnostics|close|release_owner)$/;

const NAMED: Array<[AskedKind, RegExp]> = [
  ['signIn', /^(login|signin|auth|authorize|authenticate|password|credentials?|token)$/],
  ['appPay', /^(pay|payments?|buy|purchase|checkout|charge|refund|transfer|order|donate)$/],
  ['appDelete', /^(delete|remove|destroy|drop|erase|purge|wipe|uninstall|trash|clear|cancel)$/],
  ['appInvite', /^(invite|invitation)$/],
  ['appSend', /^(send|post|publish|reply|forward|email|mail|tweet|share|message|comment|notify|upload|submit)$/],
];
const wordsOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/);

const SECRET_FILE = /(^|[\\/:])(\.ssh([\\/](?!.*\.pub$)|$)|\.gnupg|\.aws|\.azure|\.kube|\.docker[\\/]config\.json|[._]netrc|\.npmrc|\.pypirc|\.git-credentials|\.pgpass|\.vault-token|\.htpasswd|id_(rsa|dsa|ecdsa|ed25519)|[^\\/:]+\.env|\.envrc|\.env(\.(?!example|sample|template|dist|defaults|schema)[\w.-]+)?|(credentials|secrets?|passwords?)(\.(json|ya?ml|toml|ini|env|txt|csv|xml))?|[^\\/:]+\.(pem|key|p12|pfx|jks|keystore|kdbx|ovpn|ppk)|shadow|login data|logins\.json|key[34]\.db|system-key\.json)$|(^|[\\/])\.(ssh|gnupg|aws|azure|kube)[\\/](?!.*\.pub$)|^\/proc\/[^/]+\/environ$/i;
const SECRET_FOLDERS = ['.ssh', '.aws', '.gnupg', '.kube', '.azure'];
const SECRET_NAMES = [...SECRET_FOLDERS, '.env', '.env.local', 'prod.env', '.npmrc', '.netrc', '.git-credentials', 'id_rsa', 'id_ed25519', 'credentials.json'];

/** Like `.e*`. One that nobody can read, like `[z-a]`, fits everything. */
export function patternOf(step: string): RegExp {
  const readable = `^${step.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^')}$`.replace(/\[(?![^\]]*\])/g, '\\[');
  try {
    return new RegExp(readable, 'i');
  } catch {
    return /^/;
  }
}

const PATTERN = /[*?[]/;
/** What only some shells know, such as `[[:alpha:]]` and `@(a|b)`. */
const SPECIAL_PATTERN = /\[[[:]|[()|\\]/;

/** Whether a path, or a pattern such as `.e*`, reaches a file that holds passwords or keys. */
function isSecret(word: string): boolean {
  const file = word.replaceAll(SOME_FOLDER, '');
  if (SECRET_FILE.test(file) || HOLDS_VARIABLES.test(file) || /(^|[\\/])\*\*$/.test(file)) return true;
  return file.split(/[\\/]/).some((step, index, steps) => {
    if (!/[*?[]/.test(step) || /^\*+(\.\w+)?$/.test(step)) return false;
    const pattern = patternOf(step);
    return (index < steps.length - 1 ? SECRET_FOLDERS : SECRET_NAMES).some((name) => pattern.test(name));
  });
}

/** A repository keeps here where a push goes, and programs that git runs by itself. */
const DECIDES_FOR_GIT = /[\\/]\.git[\\/](.*[\\/])?(config(\.worktree)?|hooks)([\\/]|$)/i;

/** What of a command line says by itself which files it changes. */
const HAS_NAMED_ALL = new Set<Effect['kind']>(['delete', 'change', 'read', 'names', 'goTo', 'goesOn', 'open', 'close', 'block', 'loop', 'end']);

const NO_FILE = /^(\/dev\/(null|stdout|stderr|stdin|tty|fd\/\d)|nul|con|\$null|-)$/i;

const holds = (paths: path.PlatformPath, folder: string, file: string): boolean => {
  const rest = paths.relative(folder, file);
  return !/^\.\.([\\/]|$)/.test(rest) && !paths.isAbsolute(rest);
};

/** Signing in, paying and handing out secrets is asked every time. */
const EVERY_TIME = new Set<AskedKind>(['secret', 'signIn', 'appPay']);

/** What a call changes, as far as its arguments say it. */
export interface TouchedFiles {
  /**
   * Whole paths. The last step of one can be a pattern such as `*.txt`; `isDeep`: also in the folders below.
   * `isTarget`: what the call moves gets this name, or lies in it when it is a folder.
   */
  files: Array<{ file: string; how: FileFate; isDeep?: boolean; isTarget?: boolean }>;
  /** Where its commands run. */
  folders: string[];
  /** It runs something that can change more than it names. */
  isOpenEnded: boolean;
}

type Folder = string | undefined;
/** The folders a line may be in now, and the ones it may have been in since the running chain of commands began. */
interface Whereabouts { folders: Folder[]; before: Folder[] }
const together = (...folders: Folder[][]): Folder[] => [...new Set(folders.flat())];

class EffectReader {
  private readonly path: path.PlatformPath;
  readonly questions: Question[] = [];
  readonly touched: TouchedFiles = { files: [], folders: [], isOpenEnded: false };
  private readonly deleted: TouchedFiles['files'] = [];
  /** The most folders a pattern has found. */
  private mostFound = 0;

  constructor(private readonly place: ChatPlace, private readonly lasting: Question['lasting']) {
    this.path = place.isWindows ? path.win32 : path.posix;
  }

  async read(effects: Effect[], start: Folder[]): Promise<void> {
    /** The loops whose next turn begins in another folder than the first one, by where they stand. */
    const wandering = new Set<number>();
    for (let known = -1; known < wandering.size;) {
      known = wandering.size;
      await this.follow(effects, start, wandering);
    }
  }

  private async follow(effects: Effect[], start: Folder[], wandering: Set<number>): Promise<void> {
    let now: Whereabouts = { folders: start, before: start };
    const outer: Array<Whereabouts & { at: number }> = [];
    for (const [at, effect] of effects.entries()) {
      if (!HAS_NAMED_ALL.has(effect.kind)) {
        this.touched.isOpenEnded = true;
        this.touched.folders.push(...now.folders.filter((folder) => folder !== undefined));
      }
      switch (effect.kind) {
        case 'open': case 'block': case 'loop': {
          outer.push({ ...now, at });
          const folders = wandering.has(at) ? [undefined] : now.folders;
          now = { folders, before: folders };
          break;
        }
        case 'close': now = outer.pop()!; break;
        case 'end': {
          const begun = outer.pop()!;
          const folders = together(begun.folders, now.before, now.folders);
          if (effects[begun.at].kind === 'loop' && folders.length > begun.folders.length) wandering.add(begun.at);
          now = { folders, before: together(begun.before, folders) };
          break;
        }
        case 'goesOn': {
          const folders = together(now.before, now.folders);
          now = { folders, before: folders };
          break;
        }
        case 'goTo': now = { folders: await this.enter(effect.paths, now.folders), before: together(now.before, now.folders) }; break;
        case 'asks': this.ask(effect.reason, effect.about, effect.reason === 'unclear' && !effect.canLast ? undefined : this.lasting); break;
        case 'tellsLocal': if (effect.port === this.place.ownPort) this.ask('flujo', `localhost:${effect.port}`, undefined); break;
        case 'downloads': break;
        case 'runsPackage': for (const folder of now.folders) await this.runsPackage(effect.name, folder); break;
        case 'read': case 'names': for (const folder of now.folders) await this.reads(effect.path, folder, effect.kind === 'names'); break;
        default: for (const folder of now.folders) await this.touches(effect.kind, effect.path, folder, effect.kind === 'runs' ? {} : effect);
      }
    }
  }

  private ask(reason: AskedKind, about: string | undefined, lasting: Question['lasting']): void {
    this.questions.push({ reason, ...(about ? { about: about.replaceAll(SOME_FOLDER, '').slice(0, 300) } : {}), ...(lasting && !EVERY_TIME.has(reason) ? { lasting } : {}) });
  }

  /** Several changes of folder that may each have failed leave more places than anybody can follow. */
  private async enter(words: Word[], folders: Folder[]): Promise<Folder[]> {
    if (folders.length > 16 + this.mostFound) return [undefined];
    return together(...await Promise.all(folders.flatMap((folder) => words.map((word) => this.places(word, folder, true)))));
  }

  /**
   * Where everything lies that a word names. `packages/*` may find a link that leads anywhere, so FLUJO looks what is
   * there. The last step of a path is only looked up when somebody goes to that folder.
   */
  private async places(word: Word, folder: Folder, isFolder = false): Promise<Folder[]> {
    const written = word?.replaceAll(SOME_FOLDER, '').replaceAll('\\', '/').replace(/\/+$/, '');
    if (!written || !PATTERN.test(isFolder ? written : written.slice(0, Math.max(0, written.lastIndexOf('/'))))) return [await this.really(word, folder)];
    const file = /[*?[].*\/\.\.(\/|$)/.test(written) ? undefined : await this.written(written, folder);
    if (!file) return [undefined];
    // Only what the word itself says is a pattern, not a sign in the name of the folder it begins in.
    const { root } = this.path.parse(file);
    const begin = folder && this.path.parse(folder).root === root ? folder : root;
    const steps = this.path.relative(begin, file).split(this.path.sep);
    let found = [begin];
    for (const [index, step] of steps.entries()) {
      if (!PATTERN.test(step) || (!isFolder && index === steps.length - 1)) {
        found = found.map((at) => this.path.join(at, step));
        continue;
      }
      const fits = SPECIAL_PATTERN.test(step) ? /^/ : patternOf(step);
      // Some shells find the folder above with `.*`, and folders at any depth with `**`.
      if (step.includes('**') || (/^[.[]/.test(step) && fits.test('..'))) return [undefined];
      const names = await Promise.all(found.map((at) => this.place.foldersIn(at)));
      if (names.includes(undefined)) return [undefined];
      found = found.flatMap((at, place) => names[place]!.filter((name) => fits.test(name)).map((name) => this.path.join(at, name)));
    }
    this.mostFound = Math.max(this.mostFound, found.length);
    // A shell that finds nothing goes on with the pattern itself.
    return Promise.all((found.length > 0 ? found : [file]).map((at) => isFolder ? this.place.leadsTo(at) : this.followed(at)));
  }

  /** Where the path a word names really lies, or `undefined` when only the running program knows. */
  async really(word: Word, folder: Folder): Promise<Folder> {
    const at = await this.written(word, folder);
    return at && this.followed(at);
  }

  /** The whole path a word names, before the links in it are followed. */
  private async written(word: Word, folder: Folder): Promise<Folder> {
    if (word === undefined || word.includes(SOME_FOLDER) || /^~[^\\/]/.test(word)) return undefined;
    const { isWindows, home } = this.place;
    let file = isWindows ? word : word.replaceAll('\\', '/');
    if (/^~([\\/]|$)/.test(file)) file = this.path.join(home, file.slice(1));
    if (isWindows) {
      file = file.replace(/^\/([a-z])(?=\/|$)/i, (_all, drive: string) => `${drive}:/`);
      if (/^[a-z]:(?![\\/])/i.test(file) || /^[\\/](?![\\/])/.test(file) || /[^\\/. ][. ]+([\\/]|$)/.test(file)) return undefined;
    }
    if (/^[a-z][\w+.-]+:/i.test(file)) return undefined;
    // `link/../x` lies beside what the link leads to, not beside the link.
    const steps = file.split(/(?<=[^\\/])[\\/]+(?=\.\.(?:[\\/]|$))/);
    let at = this.path.isAbsolute(steps[0]) ? this.path.normalize(steps[0]) : folder && this.path.join(folder, steps[0]);
    for (const step of steps.slice(1)) {
      const real = at && await this.place.leadsTo(at);
      at = real && this.path.join(real, step);
    }
    return at;
  }

  /** What a pattern finds lies in the folder the pattern stands in. */
  private async followed(file: string): Promise<string | undefined> {
    const name = this.path.basename(file);
    if (!/[*?]/.test(name)) return this.place.leadsTo(file);
    const real = await this.place.leadsTo(this.path.dirname(file));
    return real && this.path.join(real, name);
  }

  private isInside(real: string): boolean {
    return this.place.folder !== undefined && holds(this.path, this.place.folder, real);
  }

  /** What was deleted, or the folder a changed file lies in; never one that also holds the chat's own folder or the home folder. */
  private allowable(kind: 'delete' | 'change', real: string): Question['lasting'] {
    const { home, folder = home } = this.place;
    const above = this.path.dirname(real);
    const only = [...(kind === 'change' ? [above] : []), real]
      .find((wanted) => this.path.dirname(wanted) !== wanted && !holds(this.path, wanted, home) && !holds(this.path, wanted, folder));
    return only === undefined ? undefined : { only };
  }

  async touches(kind: 'delete' | 'change' | 'runs', word: Word, folder: Folder, { isMoved, isTarget, isDeep }: { isMoved?: boolean; isTarget?: boolean; isDeep?: boolean } = {}): Promise<void> {
    if (kind === 'change' && word !== undefined && NO_FILE.test(word)) return;
    // Some shells find the folder above with `.*`.
    const isAbove = word === '-' || /^\.{1,2}[*?[]/.test((word ?? '').split(/[\\/]/).at(-1)!);
    const places = isAbove ? [undefined] : await this.places(word, folder);
    if (kind !== 'runs') this.notes(isAbove ? places : [...places, await this.written(word, folder)], { how: kind === 'delete' ? 'deleted' : isMoved ? 'moved' : 'changed', isTarget, isDeep });
    if (kind === 'delete') this.deleted.push(...together(places).flatMap((file) => file === undefined ? [] : [{ file, how: 'deleted' as const, isDeep }]));
    for (const real of places) this.touchesPlace(kind, word, real);
  }

  /** What matters about it; first, when something would be gone for good. */
  async answer(): Promise<Question[]> {
    const gone = this.deleted.length > 0 ? await this.place.goneForGood(this.deleted) : undefined;
    if (!gone) return this.questions;
    const { folder } = this.place;
    const { path: file, count, isWhole } = gone;
    const about = folder !== undefined && holds(this.path, folder, file) && this.path.relative(folder, file);
    return [{ reason: 'deleteForGood', about: about || file, lost: { count, isWhole } }, ...this.questions];
  }

  /** Where a path leads to and where it stands: a link can be deleted, and so can what it leads to. */
  private notes(places: Folder[], how: Omit<TouchedFiles['files'][number], 'file'>): void {
    this.touched.isOpenEnded ||= places.includes(undefined);
    for (const file of together(places)) if (file) this.touched.files.push({ file, ...how });
  }

  private touchesPlace(kind: 'delete' | 'change' | 'runs', word: Word, real: Folder): void {
    if (!real) return this.ask('unclear', word, undefined);
    if (this.place.keptByFlujo.some((kept) => holds(this.path, kept, real))) return this.ask('flujo', real, undefined);
    if (kind !== 'runs' && this.place.keptByFlujo.some((kept) => holds(this.path, real, kept))) return this.ask(kind, real, undefined);
    if (kind === 'change' && DECIDES_FOR_GIT.test(real)) return this.ask('unclear', real, undefined);
    if (this.isInside(real) && !(kind === 'delete' && this.path.relative(this.place.folder!, real) === '')) return;
    if (kind === 'runs') this.ask('unclear', real, undefined);
    else this.ask(kind, real, this.lasting && !this.lasting.only ? this.allowable(kind, real) : undefined);
  }

  /** `isNameOnly`: it is only shown that something is there. */
  async reads(word: Word, folder: Folder, isNameOnly = false): Promise<void> {
    if (word === undefined) return isNameOnly ? undefined : this.ask('unclear', undefined, undefined);
    // Windows opens `.env. ` and `.env::$DATA` as `.env`.
    const named = this.place.isWindows ? word.replace(/(::\$data|[. ])+$/i, '') : word;
    const shows = (file: string) => isNameOnly ? HOLDS_VARIABLES.test(file) : isSecret(file);
    const real = shows(named) ? undefined : await this.really(word, folder);
    if (shows(named) || (real && shows(real))) return this.ask('secret', word, undefined);
    // `*` finds the keys of a folder nobody knows here.
    if (!real && !folder && !isNameOnly && /[*?[]/.test(word)) return this.ask('unclear', word, undefined);
    const otherComputer = this.place.isWindows && /^[\\/]{2}(?![?.][\\/])([^\\/]+)/.exec(real ?? '')?.[1];
    if (otherComputer && !this.isInside(real!)) this.ask('send', otherComputer, this.lasting);
  }

  private async runsPackage(name: string, folder: Folder): Promise<void> {
    for (let at = folder; at && this.isInside(at); at = this.path.dirname(at)) {
      if (await this.place.exists(this.path.join(at, 'node_modules', '.bin', name))) return;
    }
    this.ask('download', name, this.lasting);
  }
}

/** The grammars a command may be read with. Left to itself, the Bash app takes `/bin/sh`; on Windows PowerShell, or Git Bash for `&&`. */
function grammarsOf(shell: unknown, command: string, isWindows: boolean): ShellGrammar[] {
  if (shell === 'bash') return ['bash'];
  if (shell === 'powershell' || shell === 'pwsh') return ['powershell'];
  if (shell === 'cmd') return ['cmd'];
  if (!isWindows) return ['posix'];
  return /&&|\|\|/.test(command) ? ['powershell', 'bash'] : ['powershell'];
}

const textOf = (value: unknown): Word => (typeof value === 'string' ? value : undefined);
/** A path as FLUJO's own apps read it: they cut off the spaces around it. */
const pathOf = (value: unknown): Word => textOf(value)?.trim();

/** A command is allowed for good only where the chat's commands begin. */
function lastingCommand({ args }: ToolAction, { isWindows, start }: ChatPlace): Question['lasting'] {
  const paths = isWindows ? path.win32 : path.posix;
  if (args.cwd !== undefined && paths.relative(start, paths.resolve(start, pathOf(args.cwd) ?? '..')) !== '') return undefined;
  const command = textOf(args.command) ?? '';
  const only = lastingPattern(command, grammarsOf(args.shell, command, isWindows)[0]);
  return only ? { only } : undefined;
}

async function readCommand(action: ToolAction, place: ChatPlace): Promise<EffectReader> {
  const { args } = action;
  const command = textOf(args.command) ?? '';
  const reader = new EffectReader(place, lastingCommand(action, place));
  const start = args.cwd === undefined ? place.start : await reader.really(pathOf(args.cwd), place.start);
  if (start) reader.touched.folders.push(start);
  for (const name of args.env && typeof args.env === 'object' ? Object.keys(args.env) : []) {
    if (changesWhatRuns(name)) reader.questions.push({ reason: 'unclear', about: name });
  }
  if (args.outputFile !== undefined) await reader.touches('change', pathOf(args.outputFile), start);
  for (const grammar of grammarsOf(args.shell, command, place.isWindows)) await reader.read(lineEffects(command, grammar), [start]);
  return reader;
}

async function shellQuestions(action: ToolAction, place: ChatPlace): Promise<Question[]> {
  const { tool, args } = action;
  if (SHELL_TYPES.has(tool)) return [{ reason: 'typing', about: textOf(args.data) ?? textOf(args.input) ?? textOf(args.text) }];
  if (SHELL_LOOKS.has(tool)) return [];
  if (!SHELL_RUNS.has(tool)) return [{ reason: 'appUnknown', lasting: {} }];
  if (args.command !== undefined && textOf(args.command) === undefined) return [{ reason: 'unclear', about: 'command' }];
  const command = textOf(args.command) ?? '';
  const reader = await readCommand(action, place);
  return (await reader.answer()).map((question) => question.reason === 'unclear' && !question.about ? { reason: 'unclear', about: command.trim().split(/\s/, 1)[0] } : question);
}

async function readFileCall({ tool, args, readOnly }: ToolAction, place: ChatPlace): Promise<EffectReader> {
  const reader = new EffectReader(place, {});
  const named = (names: string[]) => names.flatMap((name) => args[name] === undefined ? [] : [args[name]].flat().map(pathOf));
  const targets = named(['destination', 'to', 'target']);
  const changed = [...named(['path', 'paths', 'source', 'from']), ...targets];
  if (['read_file', 'get_file_info', 'search', 'list_dir', 'dir_tree', 'file_browser_ui', 'get_allowed_directories'].includes(tool)) {
    for (const file of named(['path', 'paths'])) await reader.reads(file, place.start);
  } else if (['write_file', 'edit_file', 'create_directory', 'move', 'delete'].includes(tool)) {
    for (const file of changed.length > 0 ? changed : [undefined]) await reader.touches(tool === 'delete' ? 'delete' : 'change', file, place.start, tool === 'move' ? { [targets.includes(file) ? 'isTarget' : 'isMoved']: true } : {});
  } else if (!readOnly) reader.questions.push({ reason: 'appUnknown' });
  return reader;
}

/** What a call of FLUJO's own apps for files and commands changes; `undefined` when it changes nothing. */
export async function filesTouchedBy(action: ToolAction, place: ChatPlace): Promise<TouchedFiles | undefined> {
  const { kind, tool } = action;
  if (kind === 'files') return (await readFileCall(action, place)).touched;
  if (SHELL_TYPES.has(tool)) return { files: [], folders: [place.start], isOpenEnded: true };
  return SHELL_RUNS.has(tool) ? (await readCommand(action, place)).touched : undefined;
}

/** The browser app shows the files of this computer too. */
async function browserQuestions({ tool, args, readOnly }: ToolAction, place: ChatPlace): Promise<Question[]> {
  const reader = new EffectReader(place, {});
  for (const target of [args.url, args.source, args.filePath].map(pathOf)) {
    if (!target || !/^(file:|[a-z]:[\\/]|[\\/.])/i.test(target)) continue;
    const file = /^file:/i.test(target) && URL.canParse(target) ? decodeURIComponent(new URL(target).pathname) : target;
    await reader.reads(place.isWindows ? file.replace(/^\/(?=[a-z]:)/i, '') : file, place.start);
  }
  return BROWSER_LOOKS.test(tool) || readOnly ? reader.questions : [...reader.questions, { reason: 'page', lasting: {} }];
}

function appQuestion({ tool, readOnly, destructive }: ToolAction): Question[] {
  if (readOnly) return [];
  const words = wordsOf(tool);
  const reason = NAMED.find(([, pattern]) => words.some((word) => pattern.test(word)))?.[0] ?? (destructive ? 'appChange' : 'appUnknown');
  return [{ reason, ...(EVERY_TIME.has(reason) ? {} : { lasting: {} }) }];
}

function flujoQuestions({ tool, args }: ToolAction): Question[] {
  const about = flujoToolIsAbout(tool, args) ?? tool;
  switch (whatFlujoToolDoes(tool, args)) {
    case 'looks': case 'notes': return [];
    case 'starts': return [{ reason: 'agent', about }];
    case 'sends': return [{ reason: 'send', about }];
    case 'changes': return [{ reason: 'flujo', about, lasting: {} }];
  }
}

/** What about this action matters to a person, whatever the chat's level is. */
async function questionsOf(action: ToolAction, place: ChatPlace): Promise<Question[]> {
  switch (action.kind) {
    case 'own': return [];
    case 'shell': return shellQuestions(action, place);
    case 'files': return (await readFileCall(action, place)).answer();
    case 'browser': return browserQuestions(action, place);
    case 'flujo': return flujoQuestions(action);
    default: return appQuestion(action);
  }
}

/** Whether it only reads and searches. What the other kinds of apps do beyond that matters anyway. */
async function isOnlyALook(action: ToolAction, place: ChatPlace): Promise<boolean> {
  const touched = action.kind === 'files' || action.kind === 'shell' ? await filesTouchedBy(action, place) : undefined;
  return !touched || (touched.files.length === 0 && !touched.isOpenEnded);
}

/** Whether this sends, pays, publishes or changes something for somebody else, so that a second time could hurt them. */
export async function reachesOthers(action: ToolAction, place: ChatPlace): Promise<boolean> {
  const matters = await questionsOf(action, place);
  return action.kind === 'app' ? matters.length > 0 : matters.some(({ reason }) => reason === 'send' || reason === 'publish' || reason === 'page');
}

/** Only finds, lists or waits for something. */
const onlyLooks = ({ kind, tool, args }: ToolAction): boolean =>
  (kind === 'own' && NEVER_ASKED.has(tool)) || (kind === 'shell' && SHELL_WAITS.has(tool)) || (kind === 'flujo' && whatFlujoToolDoes(tool, args) === 'looks');

export type KnownPermission = Pick<PermissionScope, 'reason' | 'only' | 'definition'>;

/** An allowed folder also holds what lies deeper in it; an allowed command is exactly that one. */
function covers(only: string | undefined, { reason, lasting }: Question, isWindows: boolean): boolean {
  if (only === lasting?.only) return true;
  return Boolean(only && lasting?.only && (reason === 'change' || reason === 'delete') && holds(isWindows ? path.win32 : path.posix, only, lasting.only));
}

/**
 * The one decision. `level` is the chat's own; `atLeast` is what this computer demands, which no permission takes away.
 * `permissions` are the ones this person gave for this tool in this place, `definitionNow` is what the tool is now.
 */
export async function needsApproval(
  level: ApprovalLevel, action: ToolAction, place: ChatPlace, permissions: readonly KnownPermission[] = [], atLeast: ApprovalLevel = 'never', definitionNow?: string,
): Promise<Decision> {
  const strictest = stricterLevel(level, atLeast);
  if (strictest === 'never' || onlyLooks(action)) return { ask: false };
  const matters = await questionsOf(action, place);
  const any = (reason: 'every' | 'looks'): Question => ({ reason, lasting: action.kind === 'shell' ? lastingCommand(action, place) : {} });
  const asked = async (at: ApprovalLevel): Promise<Question[]> => {
    if (at === 'never') return [];
    if (matters.length > 0 || at === 'matters') return matters;
    if (at === 'ask') return [any('every')];
    return await isOnlyALook(action, place) ? [] : [any('looks')];
  };
  const [demanded] = await asked(atLeast);
  if (demanded) return { ask: true, isDemanded: true, question: { reason: demanded.reason, ...(demanded.about ? { about: demanded.about } : {}), ...(demanded.lost ? { lost: demanded.lost } : {}) } };
  let changed: Question | undefined;
  for (const question of await asked(level)) {
    const given = question.lasting && permissions.filter(({ reason, only }) => reason === question.reason && covers(only, question, place.isWindows));
    if (given?.some(({ definition }) => definition === definitionNow)) continue;
    if (!given?.length) return { ask: true, question };
    changed ??= question;
  }
  return changed ? { ask: true, question: changed, isChanged: true } : { ask: false };
}
