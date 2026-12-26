// What the programs of a command line do, as far as it matters to a person: what they change or delete, and what leaves
// this computer. A program that is not listed here is one nobody can judge.
import type { AskedKind } from '@/shared/types/approval';
import { asFile, isPosix, readShellLine, turnsOf, type LinePart, type PlainCommand, type ShellGrammar, type Word } from './shellLine';

export type Effect =
  /** `isMoved`: it gets another name or place, and what is in it stays as it is. `isTarget`: that name or place. `isDeep`: also in the folders below. */
  | { kind: 'delete' | 'change' | 'read'; path: Word; isMoved?: true; isTarget?: true; isDeep?: true }
  /** Shows that something is there, not what is in it. */
  | { kind: 'names'; path: Word }
  /** Goes to one of these folders. */
  | { kind: 'goTo'; paths: Word[] }
  /** What comes now runs also when the commands before it failed: a change of folder among them may not have happened. */
  | { kind: 'goesOn' }
  | { kind: Extract<LinePart, string> }
  /** Runs a file, or what a folder holds: the project's own as long as it lies in the project. */
  | { kind: 'runs'; path: Word }
  /** Runs a program of the project when it is installed there, and one from the internet when it is not. */
  | { kind: 'runsPackage'; name: string }
  /** Sends something to a program on this computer: FLUJO itself, or one the project started. */
  | { kind: 'tellsLocal'; port: string }
  /** Fetches something from the internet. What nobody can read after that may be exactly this. */
  | { kind: 'downloads' }
  /** `canLast`: the program and its subcommand say everything there is to say, so they can be allowed for good. */
  | { kind: 'asks'; reason: AskedKind; about?: string; canLast?: boolean };

interface Call {
  program: string;
  args: Word[];
  grammar: ShellGrammar;
  fed?: PlainCommand['fed'];
  /** Whether the line sets a variable with it: `export NODE_ENV=test`. */
  isSetting?: boolean;
  /** The files a `find` before it can have found, as patterns. */
  found?: Word[];
}

type Rule = (call: Call) => Effect[];

const asks = (reason: AskedKind, about?: string): Effect => ({ kind: 'asks', reason, ...(about ? { about } : {}) });
const isOption = (word: Word) => word !== undefined && /^-./.test(word);
const setOf = (names: string) => new Set(names.split(' '));

/** Many programs take `--outp` for `--output`. */
const isNamed = (word: string, name: string) => word === name || (name.startsWith('--') && word.length > 4 && name.startsWith(word));

/** The words that are no options, without the values of the options in `valued`. */
function operands(args: Word[], valued = ''): Word[] {
  const withValue = setOf(valued);
  const found: Word[] = [];
  for (let index = 0; index < args.length; index++) {
    const word = args[index];
    if (word === '--') return [...found, ...args.slice(index + 1)];
    if (word !== undefined && withValue.has(word)) index++;
    else if (!isOption(word)) found.push(word);
  }
  return found;
}

/** The values of an option, written as `--name value`, `--name=value`, `-nvalue` or `-Name:value`. */
function valuesOf(args: Word[], names: string): Word[] {
  const wanted = names.split(' ');
  return args.flatMap((word, index) => {
    if (word === undefined) return [];
    const [, name, value] = /^(-[^=:]*)[=:](.*)$/.exec(word) ?? [];
    if (name && wanted.some((candidate) => isNamed(name, candidate))) return [value];
    if (wanted.some((candidate) => isNamed(word, candidate))) return index + 1 < args.length ? [args[index + 1]] : [];
    const short = wanted.find((candidate) => isLetter(candidate) && word.startsWith(candidate) && word.length > 2);
    return short ? [word.slice(2)] : [];
  });
}

/** Every word that could be a path, also behind an option nobody listed. */
const everyValue = (args: Word[], valued = ''): Word[] =>
  [...operands(args, valued), ...args.flatMap((word) => /^-[^=:]*[=:](.+)$/.exec(word ?? '')?.[1] ?? [])];

const isLetter = (name: string) => /^-[a-zA-Z]$/.test(name);
/** The value of a one-letter option may follow at once: `-XDELETE`. */
const hasOption = (args: Word[], names: string) => {
  const wanted = names.split(' ');
  return args.some((word) => word?.startsWith('-') && wanted.some((name) => isNamed(word.split('=')[0], name) || (isLetter(name) && word.startsWith(name))));
};
/** One-letter options may stand together: `-rf`. */
const hasLetter = (args: Word[], letter: string) => args.some((word) => word !== undefined && /^-[a-zA-Z]+$/.test(word) && word.includes(letter));

const HERE: Effect = { kind: 'runs', path: '.' };
const OUTSIDE = /(^|[\\/])\.\.([\\/]|$)|^(~([\\/]|$)|[\\/]|[a-z]:[\\/])/i;
/** The folders and files outside this one that a program is pointed at. */
const pointsAt = ({ args, grammar }: Pick<Call, 'args' | 'grammar'>): Effect[] => args.flatMap((word): Effect[] => {
  if (word === undefined) return [{ kind: 'runs', path: undefined }];
  const value = /^(?:-[^=:]*[=:]|\w+=|-[a-zA-Z](?=[\\/~]|\.\.))(.+)$/.exec(word)?.[1] ?? word;
  const isSwitch = !isPosix(grammar) && /^\/\w+(:|$)/.test(value);
  return !isSwitch && OUTSIDE.test(value) ? [{ kind: 'runs', path: value }] : [];
});

const change = (paths: Word[]): Effect[] => paths.map((path) => ({ kind: 'change', path }));
const remove = (paths: Word[]): Effect[] => paths.map((path) => ({ kind: 'delete', path }));
/** What `find` found lies in the folders below too. */
const deep = (effects: Effect[]): Effect[] => effects.map((effect) => effect.kind === 'delete' || effect.kind === 'change' ? { ...effect, isDeep: true } : effect);
const read = (paths: Word[]): Effect[] => paths.map((path) => ({ kind: 'read', path }));

/** What nobody can read before it runs. */
const runsUnknown = ({ program }: Pick<Call, 'program'>): Effect => asks('unclear', program);

const reads: Rule = ({ args }) => read(everyValue(args));
/** Shows sizes, sums or single lines. A word nobody can read yet, or a whole folder, is no question here. */
const looks: Rule = ({ args }) => read(everyValue(args).filter((word) => word !== undefined && !word.endsWith('**')));
const names: Rule = ({ args }) => everyValue(args).map((path) => ({ kind: 'names', path }));
/** `grep what files`: the first word is no file, unless an option may already have said what to look for. */
const searches = (plain: RegExp, valued = ''): Rule => (call) => {
  const isSwitch = (word: Word) => isOption(word) || (!isPosix(call.grammar) && /^\/\w+(:.*)?$/.test(word ?? ''));
  const isPlain = call.args.every((word) => !isSwitch(word) || plain.test(word!));
  const words = everyValue(call.args, `-e --regexp -Pattern --exclude --exclude-dir -g --glob --include ${valued}`).filter((word) => !isSwitch(word) && !/^\d+$/.test(word ?? ''));
  const only = valuesOf(call.args, '-g --glob --include').filter((word) => !word?.startsWith('!'));
  return looks({ ...call, args: [...(isPlain ? words.slice(1) : words), ...only] });
};
const PLAIN_SEARCH = /^-([a-dg-zA-Z]+\d*|\d+|-(?!reg|fi?l?e?(=|$))[\w-]+(=.*)?)$/;
const greps = searches(PLAIN_SEARCH);
const nothing: Rule = () => [];
const cannotTell: Rule = (call) => [runsUnknown(call)];
const always = (reason: AskedKind): Rule => ({ program, args }) => [asks(reason, [program, operands(args)[0]].filter(Boolean).join(' '))];
const changesAll: Rule = ({ args }) => change(everyValue(args));
/** What they write holds what they read. */
const rewrites: Rule = ({ args }) => [...read(everyValue(args)), ...change(everyValue(args))];

const removesAll: Rule = (call) => {
  const paths = call.grammar === 'cmd' ? call.args.filter((word) => !word?.startsWith('/')) : everyValue(call.args, '-Include -Exclude -Filter -ErrorAction -EA');
  if (paths.length === 0 && call.fed) return [runsUnknown(call)];
  // Other than in bash, `*` also finds what begins with a dot.
  const histories = isPosix(call.grammar) ? [] : paths.flatMap((word) => word && /(^|[\\/])\*$/.test(word) ? [`${word.slice(0, -1)}.git`] : []);
  return remove([...paths, ...histories]);
};

const COPY_OPTIONS = setOf('-Path -LiteralPath -Destination -Recurse -Force -Include -Exclude -Filter -Container -PassThru -ErrorAction -EA -t --target-directory');

const copies: Rule = (call) => {
  const isPlain = (call.program !== 'install' || !call.args.some(isOption)) && call.args.every((word) => !isOption(word) || COPY_OPTIONS.has(word!) || (isPosix(call.grammar) && !/^(--t|-[a-zA-Z]+t)/.test(word!)));
  if (!isPlain) return [...rewrites(call), ...change(valuesOf(call.args, '-t'))];
  const target = valuesOf(call.args, '-t --target-directory -Destination');
  const paths = operands(call.args, '-t --target-directory -Destination -Include -Exclude -Filter -m --mode -S --suffix').filter((word) => call.grammar !== 'cmd' || !word?.startsWith('/'))
    .flatMap((word): Word[] => call.grammar === 'cmd' && word ? word.split('+') : [word]);
  if (paths.length < 2 && target.length === 0) return call.fed ? [runsUnknown(call)] : read(paths);
  return target.length > 0 ? [...read(paths), ...change(target)] : [...read(paths.slice(0, -1)), ...change(paths.slice(-1).map(asFile))];
};

const moves: Rule = (call) => {
  const paths = [...everyValue(call.args, '-S --suffix').filter((word) => call.grammar !== 'cmd' || !word?.startsWith('/')), ...valuesOf(call.args, '-t')];
  if (call.fed && paths.length === 0) return [runsUnknown(call)];
  const named = valuesOf(call.args, '-t --target-directory -Destination -NewName');
  const isRename = /^ren/.test(call.program) || call.program === 'rni';
  // On Linux `rename` takes what to replace in the names, and then only files.
  const targets = named.length > 0 || (isRename && isPosix(call.grammar)) ? named : paths.slice(1).slice(-1);
  const moved = paths.filter((path) => !targets.includes(path));
  // A new name counts from the folder the file lies in.
  const besides = isRename ? moved.flatMap((path) => targets.flatMap((target) => path && target && /[\\/]/.test(path) && !/[\\/]/.test(target) ? [path.replace(/[^\\/]*$/, '') + target] : [])) : [];
  return [
    ...read(paths), ...change(moved.map(asFile)).map((effect) => ({ ...effect, isMoved: true }) as Effect),
    ...change([...targets, ...besides].map(asFile)).map((effect) => ({ ...effect, isTarget: true }) as Effect),
  ];
};

/** A link inside the folder that points out of it would hide what the next command changes or reads. */
const links: Rule = ({ args }) => {
  const paths = operands(args);
  const sources = paths.slice(0, Math.max(1, paths.length - 1));
  return [...read(sources), ...change(sources.map((path) => path !== undefined && /(^|[\\/])\.\.([\\/]|$)/.test(path) ? undefined : path)), ...change(paths.slice(sources.length))];
};

/** Windows PowerShell commands name what they write to; the text they write is no path. */
const writesNamed = (names: string): Rule => (call) => {
  const others = '-Value -Encoding -ItemType -Type -InputObject -Width';
  const isPlain = call.args.every((word) => !isOption(word) || setOf(`${names} ${others} -Force -NoNewline -Append -PassThru -Recurse -NoTypeInformation`).has(word!));
  const named = valuesOf(call.args, names);
  const paths = !isPlain ? everyValue(call.args) : named.length > 0 ? named : operands(call.args, others).slice(0, 1);
  return paths.length > 0 ? change(paths) : [runsUnknown(call)];
};

const newItem: Rule = (call) => /^(symboliclink|junction|hardlink)$/i.test(valuesOf(call.args, '-ItemType -Type')[0] ?? 'symboliclink') && hasOption(call.args, '-ItemType -Type')
  ? [...change(valuesOf(call.args, '-Path -Name')), ...links({ ...call, args: [...valuesOf(call.args, '-Target -Value'), '.'] })]
  : writesNamed('-Path -LiteralPath -Name')(call);

const LOCAL_HOST = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0|.+\.localhost)$/i;

/** The address a word means, when it is one. Programs also take `example.com/x` without `https://`. */
function addressOf(word: string): URL | undefined {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(word) ? word : `http://${word}`);
  } catch {
    return undefined;
  }
}

const RUNS_ELSEWHERE = /\.(sh|bash|zsh|ps1|psm1|bat|cmd|exe|msi|com|scr|vbs|js|mjs|cjs|ts|py|rb|pl|php|jar|dmg|pkg|deb|rpm|appimage|run|bin)$|(^|[\\/])[^.\\/]+$/i;

interface WebOptions {
  /** Options that only say how the page is fetched or shown, and those of them that take a value. */
  plain: RegExp;
  skipped: RegExp;
  file: RegExp;
  folder: RegExp;
  /** Saves under the name the address ends with. */
  named?: RegExp;
  address?: RegExp;
  method?: RegExp;
  /** Options with a value that sends something. */
  sent?: RegExp;
}

const PLAIN_HEADER = /^(accept|content-type|user-agent|cache-control|range|if-[\w-]+)\s*:/i;
const isReading = (method: Word) => /^(GET|HEAD|OPTIONS)$/i.test(method ?? '');

/** Fetching a page is reading. Everything else a web program does sends something. */
function web(call: Call, options: WebOptions, isAlwaysNamed = false): Effect[] {
  const files: Word[] = [];
  const folders: Word[] = [];
  const addresses: Word[] = [];
  let sends = false;
  let isNamedByAddress = false;
  const isListed = (word: string) => Object.values(options).some((pattern: RegExp) => pattern.test(word));
  const left = call.args.flatMap((word) => {
    const [, name, value] = /^(-[a-zA-Z]*[oOXHP]|--[\w-]+(?==))=?(.+)$/.exec(word ?? '') ?? [];
    return name && !isListed(word!) ? [name, value] : [word];
  });
  while (left.length > 0) {
    const word = left.shift();
    if (word === undefined || !isOption(word)) addresses.push(word);
    else if (options.file.test(word)) files.push(left.shift());
    else if (options.folder.test(word)) folders.push(left.shift());
    else if (options.named?.test(word)) isNamedByAddress = true;
    else if (options.address?.test(word)) addresses.push(left.shift());
    else if (options.method?.test(word)) sends = !isReading(left.shift()) || sends;
    else if (/^(-H|--header)$/.test(word)) sends = !PLAIN_HEADER.test(left.shift() ?? '') || sends;
    else if (options.skipped.test(word)) left.shift();
    else if (!options.plain.test(word)) {
      sends = true;
      if (options.sent?.test(word)) left.shift();
    }
  }
  const effects: Effect[] = change([...files, ...folders]);
  if (addresses.length === 0) return [...effects, asks('send', call.program)];
  for (const word of addresses) {
    const file = /^file:(?:\/\/[^/]*)?(.*)$/i.exec(word ?? '')?.[1];
    if (file !== undefined) {
      effects.push(...read([/[{[%]/.test(file) ? undefined : file.replace(/^\/(?=[a-z]:)/i, '')]));
      continue;
    }
    const address = word === undefined ? undefined : addressOf(word);
    if (!address || !/^(https?|ftp):$/.test(address.protocol)) return [...effects, asks('send', call.program)];
    const isLocal = LOCAL_HOST.test(address.hostname);
    const names = isNamedByAddress || (isAlwaysNamed && files.length === 0) ? [address.pathname.split('/').at(-1) || 'index.html'] : [];
    if (sends) effects.push(isLocal ? { kind: 'tellsLocal', port: address.port } : asks('send', address.host));
    if (!isLocal) effects.push({ kind: 'downloads' }, ...[...files, ...names].flatMap((file) => file && file !== '-' && RUNS_ELSEWHERE.test(file) ? [asks('download', file)] : []));
  }
  return effects;
}

const CURL: WebOptions = {
  plain: /^(-[sSLfIivk#46gN]+|--(silent|show-error|location|fail|fail-with-body|head|include|insecure|verbose|compressed|http1\.1|http2|no-progress-meter|progress-bar|globoff|no-buffer|ipv4|ipv6|create-dirs|retry-all-errors|version|help))$/,
  skipped: /^(-[sSLfk]*[mAwer]|--(max-time|connect-timeout|retry|retry-delay|retry-max-time|user-agent|write-out|referer|range|max-redirs))$/,
  file: /^(-[sSLfk]*o|--output)$/,
  folder: /^--output-dir$/,
  named: /^(-[sSLfk]*O|--remote-name)$/,
  address: /^--url$/,
  method: /^(-X|--request)$/,
  sent: /^(-[sSLfk]*[dFTub]|--(data[\w-]*|form|form-string|json|upload-file|user|cookie))$/,
};
const WGET: WebOptions = {
  plain: /^(-[qvcNrmkpSxEHKL46]+|-n[vcdHp]|--(quiet|verbose|no-verbose|continue|timestamping|recursive|mirror|convert-links|page-requisites|no-parent|no-clobber|no-check-certificate|show-progress|spider|server-response|version|help))$/,
  skipped: /^(-[TtUwARlDX]|--(timeout|connect-timeout|read-timeout|tries|user-agent|wait|accept|reject|level|domains|progress))$/,
  file: /^(-[qcnv]*[oO]|--output-document|--output-file)$/,
  folder: /^(-P|--directory-prefix)$/,
  method: /^--method$/,
  sent: /^--(post-data|post-file|body-data|body-file|user|password)$/,
};
const WEB_REQUEST: WebOptions = {
  plain: /^-(usebasicparsing|skipcertificatecheck|passthru|verbose)$/i,
  skipped: /^-(timeoutsec|useragent|maximumredirection|retryintervalsec|maximumretrycount|erroraction)$/i,
  file: /^-outfile$/i,
  folder: /^$/,
  address: /^-uri$/i,
  method: /^-method$/i,
  sent: /^-(body|headers|contenttype|infile|form|credential|token|authentication)$/i,
};

const RELEASES = /(^|[:_-])(publish|deploy|release|push|upload|ship)([:_-]|$)/i;
const releases = (program: string, names: Word[]): Effect[] => names.flatMap((name) => name && RELEASES.test(name) ? [asks('publish', `${program} ${name}`)] : []);
const isVersioned = (name: string) => /.@/.test(name);
const fileName = (file: string) => file.split(/[\\/]/).at(-1)!;

function runsFile({ program }: Pick<Call, 'program'>, file: Word): Effect[] {
  return [{ kind: 'runs', path: file }, ...(file ? releases(program, [fileName(file).replace(/\.\w+$/, '')]) : [])];
}

/** `npx name`: the program of the project, or one from the internet. */
const runsPackage: Rule = (call) => {
  const { args, program } = call;
  if (hasOption(args, '-c --call --shell-mode')) return [runsUnknown(call)];
  const named = valuesOf(args, '-p --package');
  const name = named[0] ?? operands(args, '--registry --userconfig')[0];
  if (name === undefined) return [asks('download', program)];
  if (isVersioned(name) || hasOption(args, '--registry --userconfig') || named.length > 0) return [asks('download', name)];
  return [{ kind: 'runsPackage', name }, ...ownProgram(call, name)];
};

/** A program the project brings along does the same as one of the system. */
const ownProgram = (call: Call, name: string): Effect[] => Object.hasOwn(listed, name)
  ? programEffects({ ...call, fed: undefined }, call.args.slice(call.args.indexOf(name))) : [...pointsAt(call), ...releases(call.program, [name])];

/** `uv run x` and `bundle exec x` run any program there is. */
const runsRest = (words: string, rule: Rule): Rule => (call) => {
  const [sub] = operands(call.args);
  if (sub === undefined || !setOf(words).has(sub)) return rule(call);
  const rest = call.args.slice(call.args.indexOf(sub) + 1);
  const from = rest.findIndex((word) => !/^--(frozen|locked|no-sync|offline|quiet|)$/.test(word ?? 'x'));
  if (from < 0) return [];
  const program = rest[from];
  return [HERE, ...(program !== undefined && /\.py$/.test(program) ? runsFile(call, program) : programEffects(call, rest.slice(from)))];
};

const NODE_FREE = setOf('install i ci test t tst run run-script start stop restart ls list la ll outdated view v info show why explain audit fund doctor help pack dedupe prune rebuild root prefix bin search ping update up upgrade uninstall un remove rm unlink version build lint format check install-test it store cache licenses');
const NODE_PUBLISHES = setOf('publish unpublish deprecate dist-tag access owner team org hook star unstar');
const NODE_SIGNS_IN = setOf('login adduser logout token profile whoami');
const NODE_ADDS = setOf('install i add install-test it update up upgrade');

/** npm, pnpm, yarn and bun: what the project brings runs, what comes new from the internet is asked for. */
const nodePackages: Rule = (call) => {
  const { program, args } = call;
  const values = '--prefix -C --dir --cwd -w --workspace --filter -F --loglevel --registry --script-shell --userconfig --otp --tag';
  if (args.includes(undefined) || hasOption(args, '--script-shell --userconfig --node-options') || (program === 'bun' && hasOption(args, '-e --eval -p --print -r --preload'))) return [runsUnknown(call)];
  const [sub = program === 'npm' ? 'help' : 'install', ...names] = operands(args, values) as string[];
  const placed = [HERE, ...pointsAt(call), ...change(valuesOf(args, '--prefix -C --dir --cwd'))];
  const about = [sub, ...names].join(' ');
  if (hasOption(args, '-g --global --location') || (program === 'yarn' && sub === 'global')) return [asks('system', `${program} ${about}`)];
  if (sub === 'workspace' && program === 'yarn') return [HERE, ...nodePackages({ ...call, args: args.slice(args.indexOf(names[0]) + 1) })];
  if (sub === 'workspaces' || sub === 'recursive') return [runsUnknown(call)];
  if (NODE_PUBLISHES.has(sub)) return [asks('publish', `${program} ${sub}`)];
  if (NODE_SIGNS_IN.has(sub)) return [asks('signIn', `${program} ${sub}`)];
  if (['exec', 'x', 'dlx'].includes(sub)) return [...placed, ...runsPackage({ ...call, args: args.slice(args.indexOf(sub) + 1) })];
  if (['create', 'init'].includes(sub)) return names.length > 0 ? [asks('download', names[0])] : placed;
  if (names.some((name) => /auth|token|password/i.test(name)) && (sub === 'get' || names[0] === 'get')) return [asks('secret', `${program} ${about}`)];
  if (['config', 'set', 'c', 'get'].includes(sub)) return sub === 'get' || ['get', 'list', 'ls'].includes(names[0]) ? [] : [asks('system', `${program} ${sub}`)];
  if (NODE_ADDS.has(sub) && (names.length > 0 || hasOption(args, '--registry'))) return [asks('download', names.join(' ') || program)];
  if (['link', 'ln', 'patch', 'env', 'setup', 'self-update'].includes(sub)) return [asks('system', `${program} ${sub}`)];
  if (program === 'npm' && !NODE_FREE.has(sub)) return [runsUnknown(call)];
  if (sub === 'cache' && names[0] !== 'ls') return [asks('system', `${program} ${about}`)];
  if (['run', 'run-script'].includes(sub)) return [...placed, ...releases(`${program} run`, names.slice(0, 1))];
  return [...placed, ...(program === 'npm' || NODE_FREE.has(sub) ? [] : ownProgram(call, sub))];
};

const GIT_FREE = setOf('status log diff show branch tag remote fetch pull add commit checkout switch restore reset stash merge rebase cherry-pick revert clean init clone mv rm blame grep ls-files ls-tree ls-remote rev-parse rev-list describe shortlog reflog show-ref show-branch for-each-ref cat-file hash-object merge-base merge-tree name-rev diff-tree diff-index diff-files apply am notes count-objects gc prune fsck archive bundle format-patch range-diff whatchanged worktree sparse-checkout symbolic-ref update-index update-ref write-tree read-tree commit-tree var version help check-ignore check-attr check-ref-format repack pack-refs submodule bisect config stripspace interpret-trailers mktree');
const GIT_LOOKS = setOf('status log diff show blame grep ls-files ls-tree ls-remote rev-parse rev-list describe shortlog reflog show-ref show-branch for-each-ref cat-file merge-base name-rev diff-tree diff-index diff-files count-objects var version help check-ignore check-attr check-ref-format range-diff whatchanged stripspace');
/** Shows what a file holds or held. */
const GIT_READS = setOf('show blame cat-file');
const GIT_TALKS = setOf('fetch pull clone ls-remote remote submodule');
/** Settings of a repository that only say how things look or who writes; others can name a program to run. */
const GIT_SETTINGS = /^(user\.(name|email)|color\..+|core\.(autocrlf|eol|safecrlf|longpaths|filemode|ignorecase|quotepath|whitespace|abbrev)|(pull|branch\..+)\.(rebase|ff|merge)|init\.defaultbranch|merge\.(conflictstyle|ff)|diff\.(algorithm|renames|colormoved)|(fetch|push)\.(prune|default|autosetupremote)|log\..+|status\..+|rerere\.enabled|commit\.gpgsign|advice\..+)$/i;

const git: Rule = (call) => {
  const effects: Effect[] = [{ kind: 'open' }];
  let index = 0;
  for (; index < call.args.length && call.args[index]?.startsWith('-'); index++) {
    const option = call.args[index]!;
    if (option === '-C') effects.push({ kind: 'goTo', paths: [call.args[++index]] });
    else if (/^--(git-dir|work-tree|namespace)/.test(option)) effects.push(...change([option.includes('=') ? option.slice(option.indexOf('=') + 1) : call.args[++index]]));
    else if (/^(-c|--config-env|--exec-path=)/.test(option)) return [runsUnknown(call)];
  }
  const sub = call.args[index];
  const args = call.args.slice(index + 1);
  if (sub === undefined) return index < call.args.length ? [runsUnknown(call)] : [];
  effects.push(...gitCommand(call, sub, args), { kind: 'close' });
  return effects;
};

function gitCommand(call: Call, sub: string, args: Word[]): Effect[] {
  if (sub === 'push' || sub === 'send-email') return [asks('publish', `git ${sub}`)];
  if (sub.startsWith('credential')) return [asks('secret', `git ${sub}`)];
  const names = operands(args, '-b -B -m --message -F -n --reason');
  const runsProgram = hasOption(args, '--upload-pack --receive-pack --exec --ext-diff --open-files-in-pager --template --config --unsafe-paths')
    || args.some((word) => /^-O./.test(word ?? '')) || (sub === 'rebase' && args.some((word) => /^-x/.test(word ?? ''))) || (sub === 'clone' && args.some((word) => /^-[a-z]*[cu]/.test(word ?? '')));
  if (!GIT_FREE.has(sub) || runsProgram || (sub === 'bisect' && names[0] === 'run') || (sub === 'submodule' && names[0] === 'foreach')) return [runsUnknown({ ...call, program: `git ${sub}` })];
  if (sub === 'config') {
    if (hasOption(args, '--global --system --file -f')) return hasOption(args, '--get --list -l') ? [] : [asks('system', 'git config')];
    const name = ['get', 'set', 'list', 'unset'].includes(names[0] ?? '') ? names[1] : names[0];
    return hasOption(args, '--get --get-all --list -l --unset') || names.length < 2 || names[0] === 'get' || GIT_SETTINGS.test(name ?? '') ? [] : [runsUnknown({ ...call, program: 'git config' })];
  }
  if (GIT_TALKS.has(sub) && args.some((word) => word === undefined || /^(ext|fd)::/.test(word))) return [args.includes(undefined) ? asks('send', `git ${sub}`) : runsUnknown({ ...call, program: `git ${sub}` })];
  // Where a push goes is decided here.
  if (sub === 'remote' && ['add', 'set-url', 'rename'].includes(names[0] ?? '')) return [runsUnknown({ ...call, program: `git remote ${names[0]}` })];
  if (sub === 'archive' && hasOption(args, '--remote')) return [asks('send', `git ${sub}`)];
  const files = [
    ...(sub === 'grep' ? greps({ ...call, args }) : GIT_READS.has(sub) ? read(args) : GIT_LOOKS.has(sub) ? looks({ ...call, args }) : ['clone', 'init', 'worktree'].includes(sub) ? [] : change(['.'])),
    ...change(valuesOf(args, '--output -o --output-directory --separate-git-dir --directory')),
    ...(GIT_TALKS.has(sub) ? read(names.filter((name) => /^[\\/]{2}/.test(name ?? ''))) : []),
    ...(sub === 'clone' || (GIT_TALKS.has(sub) && (names.some((name) => /:\/\/|@.*:/.test(name ?? '')) || /^[\w.-]+:/.test(names[0] ?? ''))) ? [{ kind: 'downloads' } as const] : []),
  ];
  if (sub === 'clone') return [...files, ...change(names.slice(1))];
  if (sub === 'clean' && !hasOption(args, '--dry-run') && !hasLetter(args, 'n')) return [...files, ...(names.length > 0 ? remove(names) : remove(['./*']))];
  if (sub === 'worktree') return ['add', 'move', 'remove'].includes(names[0] ?? '') ? [...files, ...(names[0] === 'remove' ? remove(names.slice(1)) : change(names.slice(1, 2)))] : files;
  if (['init', 'mv', 'rm', 'bundle'].includes(sub)) return [...files, ...change(sub === 'bundle' ? names.slice(1, 2) : names)];
  return files;
}

interface Subcommands { free: string; publish?: string; download?: string; system?: string; signIn?: string; secret?: string }

const MATTERS_FIRST = ['publish', 'download', 'system', 'signIn', 'secret'] as const;

/** A program whose first words say what it does. What is not listed goes to `otherwise`. */
const byWords = (lists: Subcommands, otherwise: AskedKind = 'unclear', valued = ''): Rule => (call) => {
  const words = operands(call.args, valued);
  const [first, second] = words;
  const about = [call.program, first, second].filter(Boolean).join(' ');
  if (first === undefined && words.length === 0) return otherwise === 'unclear' || call.args.some((word) => /^(-v|-h|--version|--help)$/.test(word!)) ? pointsAt(call) : [asks(otherwise, call.program)];
  if (first === undefined) return [runsUnknown(call)];
  const isListed = (list = '') => list.split(',').some((entry) => entry === first || entry === `${first} ${second}` || entry === `${first} *`);
  const reason = MATTERS_FIRST.find((candidate) => isListed(lists[candidate]));
  if (reason) return [asks(reason, about)];
  if (isListed(lists.free)) return pointsAt(call);
  return [{ kind: 'asks', reason: otherwise, about, canLast: true }];
};

/** A tool that works on the project and runs what the project says. */
const ofProject = (rule: Rule = projectTool): Rule => (call) => [HERE, ...rule(call)];

function projectTool(call: Call): Effect[] {
  if (call.args.some((word) => /^--?(e|eval|exec|execute|wrapper)(=|$)/.test(word ?? ''))) return [runsUnknown(call)];
  return [...pointsAt(call), ...releases(call.program, operands(call.args))];
}

const PYTHON_MODULES = setOf('pytest unittest venv json.tool http.server compileall mypy black ruff flake8 pylint isort build coverage doctest timeit pyright tox');

const pip: Rule = (call) => {
  const [sub, ...names] = operands(call.args, '-r --requirement -i --index-url --extra-index-url -t --target -c --constraint');
  if (sub === undefined) return call.args.length > 0 && call.args.includes(undefined) ? [runsUnknown(call)] : [];
  if (['list', 'show', 'freeze', 'check', 'help', 'debug', 'index', 'inspect'].includes(sub)) return [];
  return [asks(sub === 'install' || sub === 'download' ? 'download' : 'system', [call.program, sub, ...names.filter((name) => name !== undefined)].join(' '))];
};

/** Runs a file: one of the project is the project's own, code in the line itself nobody can judge. */
const interpreter = (plain: RegExp): Rule => (call) => {
  const { args } = call;
  const at = args.findIndex((word) => !isOption(word));
  const before = at < 0 ? args : args.slice(0, at);
  if (before.some((word) => !plain.test(word!.replaceAll('_', '-')))) return [runsUnknown(call)];
  if (at < 0) return before.some((word) => /^(-v|-V|-h|--version|--help|--test)$/.test(word!)) ? [HERE] : [runsUnknown(call)];
  const script = args[at];
  if (script !== undefined && /^[a-z]+:\/\//i.test(script)) return [asks('download', script)];
  return [...runsFile(call, script), ...pointsAt({ ...call, args: args.slice(at + 1).filter((word) => word !== undefined) })];
};

const node = interpreter(/^(-[vh]|--(test|watch|no-|max-|enable-|disable-|trace-|env-file|experimental-(strip|transform|test|vm|sqlite|websocket|permission)|stack-|expose-|preserve-symlinks|unhandled-rejections|check|version|help|inspect|cpu-prof|heap-prof).*)$/);

const pythonFile = interpreter(/^(-([uBOsSEIvqbVh]+|[WX].*)|--version|--help)$/);

const python: Rule = (call) => {
  const at = call.args.indexOf('-m');
  if (at < 0 || !call.args.slice(0, at).every((word) => /^-[uBOsSEIvqb]+$/.test(word ?? ''))) return pythonFile(call);
  const name = call.args[at + 1];
  const inner = { ...call, program: name ?? '', args: call.args.slice(at + 2) };
  return name === 'pip' ? pip(inner) : name && PYTHON_MODULES.has(name) ? [HERE, ...pointsAt(inner)] : [runsUnknown(call)];
};

const PLAIN_SED = /^(\d+|\$|\/[^/]*\/)?(,(\d+|\$|\/[^/]*\/))?\s*(!?[pdq=]|[sy]([^\w\s\\])(?:\\.|(?!\5)[^\\])*\5(?:\\.|(?!\5)[^\\])*\5[gIip\d]*)?$/;

const sed: Rule = (call) => {
  const { args } = call;
  const scripts = valuesOf(args, '-e --expression');
  const [first, ...files] = operands(args, '-e --expression -f --file');
  const all = scripts.length > 0 ? scripts : [first];
  if (hasOption(args, '-f --file') || args.some((word) => word === undefined || /^-[a-zA-Z]*f/.test(word)) || !all.every((script) => script?.split(';').every((part) => PLAIN_SED.test(part.trim())))) return [runsUnknown(call)];
  const paths = scripts.length > 0 ? [first, ...files].filter((word) => word !== undefined) : files;
  return args.some((word) => /^(-[a-zA-Z]*i|--in-place)/.test(word ?? '')) ? change(paths) : read(paths);
};

const awk: Rule = (call) => {
  const [script, ...files] = operands(call.args, '-F -v');
  return script === undefined || call.args.some((word) => isOption(word) && !/^-[Fv]/.test(word!)) || /system|getline|ENVIRON|\||>|@/.test(script) ? [runsUnknown(call)] : read(files);
};

/** Where `find` starts. */
function rootsOf(words: Word[]): Word[] {
  const at = words.findIndex((word) => /^[-(!]/.test(word ?? '') && !/^-[HLPDO]/.test(word!));
  const starts = words.slice(0, at < 0 ? undefined : at).filter((word) => !isOption(word));
  return starts.length > 0 ? starts : ['.'];
}

/** The files `find` can find, as patterns: `**` stands for any. */
function foundBy(words: Word[]): Word[] {
  const isOr = (word: Word) => /^(-o|-or|,)$/.test(word ?? '');
  const branches = words.reduce<Word[][]>((all, word) => isOr(word) ? [...all, []] : [...all.slice(0, -1), [...all.at(-1)!, word]], [[]]);
  const names = branches.map((tests) => tests.find((_word, index) => /^-i?name$/.test(tests[index - 1] ?? '') && !/^(!|-not)$/.test(tests[index - 2] ?? '')));
  const isLimited = names.every((name) => name && !/[\\/]|^\*+$/.test(name)) && !words.some((word, index) => word === '(' && /^(!|-not)$/.test(words[index - 1] ?? ''));
  return rootsOf(words).flatMap((root) => (isLimited ? names : ['**']).map((name) => root && `${root}/${name}`));
}

const find: Rule = (call) => {
  const { args } = call;
  if (args.includes(undefined)) return [runsUnknown(call)];
  const words = args as string[];
  const found = foundBy(words);
  const written = valuesOf(args, '-fprint -fprint0 -fls -fprintf');
  const effects = [...change(written), ...(words.includes('-delete') ? deep(remove(found)) : [])];
  for (let at = 0; at < words.length; at++) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(words[at])) continue;
    const end = words.findIndex((word, index) => index > at && (word === ';' || word === '+'));
    if (end < 0 || words.includes('-L') || words.includes('-follow')) return [runsUnknown(call)];
    const inner = words.slice(at + 1, end);
    effects.push(...found.flatMap((file) => deep(programEffects({ ...call, fed: undefined }, inner.map((word) => word === '{}' ? file : word.includes('{}') ? undefined : word)))));
    at = end;
  }
  return effects;
};

const xargs: Rule = (call) => {
  let index = 0;
  for (; index < call.args.length && isOption(call.args[index]); index++) {
    if (/^-[nPILdasEJ]$|^--(max-args|max-procs|replace|delimiter|arg-file)$/.test(call.args[index]!)) index++;
  }
  const inner = call.args.slice(index).map((word) => word?.includes('{}') ? undefined : word);
  const effects = inner.length > 0 ? programEffects({ ...call, fed: undefined }, [...inner, undefined]) : [];
  // Without it a name with a space in it is taken for two others.
  const areNamesWhole = call.args.slice(0, index).some((word) => /^(-0|--null)$/.test(word ?? ''));
  return [
    ...read(valuesOf(call.args.slice(0, index), '-a --arg-file')),
    ...effects.flatMap((effect) => {
      if (!call.found || !('path' in effect) || effect.path !== undefined) return [effect];
      if (effect.kind === 'read') return read(call.found);
      return areNamesWhole && (effect.kind === 'delete' || effect.kind === 'change') ? deep(call.found.map((path) => ({ ...effect, path }))) : [effect];
    }),
  ];
};

/** What runs in a program of its own: a change of folder in it ends with it. */
const apart = (rule: Rule): Rule => (call) => [{ kind: 'open' }, ...rule(call), { kind: 'close' }];

/** Programs that only start another one: `time npm test`. */
const passesOn = (plain: RegExp, valued = ''): Rule => (call) => {
  const withValue = setOf(valued);
  let index = 0;
  for (; index < call.args.length && isOption(call.args[index]); index++) {
    if (withValue.has(call.args[index]!)) index++;
    else if (!plain.test(call.args[index]!)) return [runsUnknown(call)];
  }
  return index < call.args.length ? programEffects(call, call.args.slice(index)) : [];
};

const timeout: Rule = (call) => {
  if (/^\/t$/i.test(call.args[0] ?? '')) return [];
  const at = call.args.findIndex((word) => word !== undefined && /^\d/.test(word));
  return at < 0 ? [runsUnknown(call)] : programEffects(call, call.args.slice(at + 1));
};

const env: Rule = (call) => {
  const at = call.args.findIndex((word) => word === undefined || !/^(\w+=|-i$|-u\w)/.test(word));
  const set = (at < 0 ? call.args : call.args.slice(0, at)).map((word) => word!.split('=')[0]);
  if (set.some(changesWhatRuns) || isOption(call.args[at])) return [runsUnknown(call)];
  return at < 0 ? [asks('secret', call.program)] : programEffects(call, call.args.slice(at));
};

/** Reads the line a shell is given. Without one it runs a file, or what it is fed. */
const shell = (inner: ShellGrammar): Rule => (call) => {
  const { args } = call;
  const line = (words: Word[]): Effect[] => words.length === 0 || words.includes(undefined)
    ? [runsUnknown(call)] : [{ kind: 'open' }, ...lineEffects(words.join(' '), inner), { kind: 'close' }];
  const at = args.findIndex((word) => !isOption(word) && !(inner === 'cmd' && /^\/[a-z]/i.test(word ?? '')));
  const options = at < 0 ? args : args.slice(0, at);
  const rest = at < 0 ? [] : args.slice(at);
  if (inner === 'cmd') return options.length > 0 && options.every((word) => /^\/[ckdsq]$/i.test(word!)) ? line(rest) : [runsUnknown(call)];
  if (inner === 'powershell') {
    const found = args.findIndex((word) => /^-(f|file)$/i.test(word ?? ''));
    if (found >= 0) return [...runsFile(call, args[found + 1]), ...pointsAt({ ...call, args: args.slice(0, found) })];
    const values = /^-(ep|ex|executionpolicy|w|windowstyle)$/i;
    const from = args.findIndex((word, index) => !values.test(word ?? '') && !values.test(args[index - 1] ?? '') && !/^-(nop|noprofile|nol|nologo|noni|noninteractive|sta|mta)$/i.test(word ?? ''));
    if (from < 0) return [runsUnknown(call)];
    return line(/^-c(o(m(m(a(nd?)?)?)?)?)?$/i.test(args[from] ?? '') ? args.slice(from + 1) : isOption(args[from]) ? [undefined] : args.slice(from));
  }
  if (options.some((word) => !/^(-[a-zA-Z]+|--(norc|noprofile|posix|login|verbose))$/.test(word!))) return [runsUnknown(call)];
  if (options.some((word) => /^-[a-zA-Z]*c/.test(word!))) return line(rest.slice(0, 1));
  return rest.length === 0 || options.some((word) => /^-[a-zA-Z]*[sioO]/.test(word!)) || rest[0]?.startsWith('+')
    ? [runsUnknown(call)] : [...runsFile(call, rest[0]), ...pointsAt({ ...call, args: rest.slice(1).filter((word) => word !== undefined) })];
};

/** The drives of PowerShell that hold variables: listing one shows what is in them. */
export const HOLDS_VARIABLES = /^(env|variable):|(^|[\\/])(environment|variable)::/i;
const PLAIN_GO = /^-(-|[LPe@]+|((literal)?path|passthru)(:.*)?)$/i;

const goesTo: Rule = ({ args, grammar, program }) => {
  const words = grammar === 'cmd' ? args.filter((word) => !/^\/d$/i.test(word ?? '')) : everyValue(args);
  const isClear = !args.includes(undefined) && words.length < 2 && (grammar === 'cmd' || args.every((word) => !isOption(word) || PLAIN_GO.test(word!)));
  const [folder = grammar === 'cmd' ? '.' : '~'] = words;
  // `cd -` and `popd` go back to where the shell was.
  const isBack = /^pop/.test(program) || /^[-+]\d*$/.test(folder!) || (program === 'pushd' && args.length === 0);
  const there: Effect = { kind: 'goTo', paths: [isClear && !isBack ? folder : undefined] };
  if (grammar !== 'powershell' || isBack) return [there];
  if (words.some((word) => HOLDS_VARIABLES.test(word ?? ''))) return [asks('secret', program), there];
  return isClear ? [there] : [asks('unclear', program), there];
};

const archives: Rule = (call) => {
  const runsProgram = hasOption(call.args, '--to-command --checkpoint-action --use-compress-program --rsh-command --info-script --new-volume-script --absolute-names --unzip-command')
    || call.args.some((word, index) => word === undefined || /^-TT/.test(word) || (call.program === 'tar' && (index === 0 ? /^-?[a-zA-Z]*[IFP][a-zA-Z]*$/ : /^-[a-zA-Z]*[IFP]/).test(word)));
  return runsProgram ? [runsUnknown(call)] : [...rewrites(call), ...change(valuesOf(call.args, '-C -o -d'))];
};

/** A program that shows passwords and keys when its words match. */
const mayShowSecrets = (shown: RegExp, rule: Rule): Rule => (call) =>
  shown.test(call.args.map((word) => word ?? '').join(' ')) ? [asks('secret', [call.program, ...operands(call.args).slice(0, 2)].join(' '))] : rule(call);

const listed: Record<string, Rule> = {};
const define = (names: string, rule: Rule) => { for (const name of names.split(' ')) listed[name] = rule; };

define('cat head tail more cut diff comm nl tac rev fold column od hexdump strings', reads);
define('ls dir stat eza exa', names);
define('wc cmp file md5sum sha1sum sha224sum sha256sum sha384sum sha512sum shasum cksum du', looks);
define('grep egrep fgrep', greps);
define('sls select-string findstr', searches(/^(-(casesensitive|simplematch|allmatches|notmatch)|\/[belrsixvnmop]+)$/i));
define('base64 tree', ({ args }) => [...read(operands(args)), ...change(valuesOf(args, '-o --output'))]);
define('jq', (call) => call.args.some((word) => word !== undefined && /\$ENV|\benv\b/.test(word)) ? [asks('secret', 'jq')] : greps(call));
define('bat', (call) => hasOption(call.args, '--pager') ? [runsUnknown(call)] : reads(call));
define('ag ack', (call) => hasOption(call.args, '--pager') ? [runsUnknown(call)] : greps(call));
define('less', (call) => call.args.some((word) => /^(\+|--|-(?![RSNFXeiInEM]+$))/.test(word ?? '')) ? [runsUnknown(call)] : reads(call));
define('gc get-content type fc import-csv format-hex', reads);
define('get-childitem gci get-item gi test-path resolve-path rvpa', names);
define('get-itemproperty gp get-filehash get-acl', looks);
define('get-process gps get-service gsv get-date get-location gl get-command gcm get-help get-member gm get-module get-host get-culture get-random get-unique gu get-psdrive get-volume get-disk get-netadapter get-netipaddress get-nettcpconnection get-computerinfo get-timezone get-uptime get-verb get-package get-executionpolicy split-path join-path convertto-json convertfrom-json convertto-csv convertfrom-csv convertto-html', nothing);
define('get-clipboard gcb get-variable gv convertfrom-securestring pbpaste xclip xsel wl-paste', always('secret'));
define('pwd echo which where whereis whoami id groups uname uptime df free tr basename dirname realpath readlink seq true false test [ ] sleep wait jobs bg fg disown expr nproc lsof ss netstat tput clear cls exit break continue shift unset : return ver title color pause get-alias tasklist systeminfo lscpu lsblk', nothing);
define('printf', nothing);
define('read', ({ program, args }) => args.includes(undefined) ? [asks('unclear', program)] : []);
define('ps', ({ program, args, grammar }) => isPosix(grammar) && (hasLetter(args, 'E') || operands(args, '-o -p -u -U -C -t -g -O --sort').some((word) => /^[a-z]*e[a-z]*$/.test(word ?? ''))) ? [asks('secret', program)] : []);
define('set', ({ program, args, grammar }) => args.length === 0 || grammar === 'cmd' ? [asks('secret', program)] : grammar === 'powershell' || args.includes(undefined) ? [asks('unclear', program)] : []);
define('export declare typeset local readonly', ({ program, args, isSetting }) => args.some((word) => word === undefined || (isOption(word) && !/^-[aAfFgprx]+$/.test(word))) ? [asks('unclear', program)]
  : (!isSetting && operands(args).length === 0) || hasLetter(args, 'p') ? [asks('secret', program)] : []);
define('% foreach foreach-object', (call) => call.args.some((word) => word !== undefined && !isOption(word)) ? [runsUnknown(call)] : []);
define('? where-object where select select-object sort-object measure measure-object group group-object ft fl format-table format-list format-wide out-string out-host out-null write-host write-output write-error write-warning write-verbose compare compare-object start-sleep tee-host', nothing);
define('sort', ({ args }) => hasOption(args, '--compress-program') || args.some((word) => /^\/o/i.test(word ?? '')) ? [asks('unclear', 'sort')] : [...read(operands(args)), ...change(valuesOf(args, '-o --output'))]);
define('uniq', ({ args }) => [...read(operands(args).slice(0, 1)), ...change(operands(args).slice(1))]);
define('rg', (call) => hasOption(call.args, '--pre --hostname-bin') ? [runsUnknown(call)] : searches(PLAIN_SEARCH, '-t --type -T --type-not')(call));
define('fd fdfind', (call) => hasOption(call.args, '--exec --exec-batch') || hasLetter(call.args, 'x') || hasLetter(call.args, 'X') ? [runsUnknown(call)] : looks(call));
define('date hostname', ({ program, args }) => operands(args).some((word) => !word?.startsWith('+')) || hasOption(args, '-s --set') ? [asks('system', program)] : []);
define('ping nslookup dig host traceroute tracert test-netconnection resolve-dnsname', ({ program, args }) => args.includes(undefined) ? [asks('send', program)] : []);
define('printenv', always('secret'));
define('env', apart(env));
define('rm rmdir unlink shred del erase rd ri remove-item trash clear-content clc clear-item', removesAll);
define('cp copy copy-item cpi xcopy install', copies);
define('robocopy', (call) => call.args.some((word) => /^\/(mov|(uni)?log|job)/i.test(word ?? '')) ? [runsUnknown(call)] : [...read(call.args.slice(0, 1)), ...change(call.args.slice(1, 2))]);
define('mv move move-item mi ren rename rename-item rni', moves);
define('ln mklink', links);
define('touch mkdir md truncate tee chmod chgrp mkfifo chown icacls attrib takeown', changesAll);
define('split csplit gzip gunzip bzip2 bunzip2 xz unxz zstd dos2unix unix2dos', rewrites);
define('tar zip unzip 7z 7za', archives);
define('dd', ({ args }) => args.flatMap((word) => word === undefined ? [asks('unclear', 'dd')] : word.startsWith('of=') ? change([word.slice(3)]) : word.startsWith('if=') ? read([word.slice(3)]) : []));
define('set-content add-content ac out-file tee-object export-csv epcsv export-clixml', writesNamed('-Path -LiteralPath -FilePath'));
define('compress-archive expand-archive', ({ args }) => [...read(everyValue(args, '-CompressionLevel')), ...change(everyValue(args, '-Path -LiteralPath -CompressionLevel'))]);
define('new-item ni', newItem);
define('sed', sed);
define('awk gawk mawk nawk', awk);
// `find` of Windows searches in files.
define('find', apart((call) => isPosix(call.grammar) ? find(call) : [...find(call), ...reads(call)]));
define('xargs', apart(xargs));
define('time nohup exec', apart(passesOn(/^-p$/)));
define('builtin', passesOn(/^-p$/));
define('command', (call) => /^-[vV]$/.test(call.args[0] ?? '') ? [] : passesOn(/^-p$/)(call));
define('setsid stdbuf caffeinate nice ionice', apart(passesOn(/^-([wfcdisu]+|[oien].+|\d+)$/, '-n -c -t')));
define('timeout gtimeout', apart(timeout));
define('cd chdir pushd popd set-location sl push-location pop-location', goesTo);
define('bash', shell('bash'));
define('sh dash ash', shell('posix'));
// These two have signs of their own that nobody reads here.
define('zsh ksh', (call) => call.args.some((word) => /^-[a-zA-Z]*c/.test(word ?? '')) ? [runsUnknown(call)] : shell('posix')(call));
define('pwsh powershell', shell('powershell'));
define('cmd', shell('cmd'));
define('source .', (call) => runsFile(call, call.args[0]));
define('eval', (call) => call.args.some((word) => word === undefined || /\beval\b/.test(word)) || !isPosix(call.grammar) ? [runsUnknown(call)] : lineEffects(call.args.join(' '), call.grammar));
define('iex invoke-expression invoke-command icm start-process saps start open xdg-open ii invoke-item start-job osascript wscript cscript mshta rundll32 regsvr32', cannotTell);

define('git', git);
define('npm pnpm yarn bun', nodePackages);
define('npx bunx pnpx', runsPackage);
define('node nodejs', node);
define('python python3 py', python);
define('pip pip3', pip);
define('tsx ts-node ruby php perl lua rscript julia', interpreter(/^(-[vVhwW]|--(version|help|watch|tsconfig.*|project.*))$/));
define('deno', (call) => ['test', 'fmt', 'lint', 'check', 'task', 'bench', 'doc', 'info'].includes(call.args[0] ?? '') ? projectTool(call)
  : call.args[0] === 'run' ? interpreter(/^(-A|--(allow|no|deny|unstable|check|watch).*)$/)({ ...call, args: call.args.slice(1) }) : [runsUnknown(call)]);
define('uv', runsRest('run', ofProject(byWords({ free: 'sync,lock,venv,tree,pip list,pip show,pip freeze,python list,build,version', publish: 'publish', download: 'add,tool *,pip install,pip sync,python install', system: 'self update,cache clean' }))));
define('uvx pipx', always('download'));
define('poetry pipenv', runsRest('run', ofProject(byWords({ free: 'install,show,lock,build,check,version,env info,env list,sync,graph', publish: 'publish', download: 'add,update,upgrade', system: 'remove,uninstall,config *,self *,cache *' }))));
define('cargo', ofProject(byWords({ free: 'build,b,check,c,test,t,run,r,bench,fmt,clippy,doc,clean,tree,metadata,update,fetch,new,init,remove,version,search,vendor,package,nextest', publish: 'publish,yank,owner', download: 'install,add', signIn: 'login,logout' })));
define('go', ofProject((call) => /@/.test(operands(call.args)[1] ?? '') ? [asks('download', operands(call.args)[1])] : byWords({ free: 'build,test,run,vet,fmt,mod *,list,env,doc,version,generate,clean,tool,work *', download: 'get,install' })(call)));
define('dotnet', ofProject(byWords({ free: 'build,test,run,restore,clean,publish,pack,new,format,list,sln *,--info,watch', publish: 'nuget push,nuget delete', download: 'add package,tool install,package add', system: 'workload *,tool update,tool uninstall' })));
define('make gmake cmake ninja', ofProject((call) => {
  if (call.args.some((word) => /^(--?eval|-E.*)(=|$)|^\w+=.*[\s;&|$`(]/.test(word ?? '') || changesWhatRuns(/^(\w+)=/.exec(word ?? '')?.[1] ?? ''))) return [runsUnknown(call)];
  return call.args.some((word) => word === 'install' || word === '--install') ? [asks('system', `${call.program} install`)] : [...pointsAt(call), ...releases(call.program, operands(call.args))];
}));
define('tsc jest vitest mocha ava eslint prettier biome stylelint vite next nuxt astro webpack rollup esbuild swc turbo nx parcel playwright cypress storybook tailwindcss postcss sass pytest tox nox mypy ruff black flake8 pylint isort coverage pyright rustc rustfmt gcc g++ cc clang clang-format clang-tidy javac java kotlinc swiftc swift rspec rubocop phpunit phpstan shellcheck hadolint markdownlint commitlint lint-staged husky lerna changeset mvn mvnw gradle gradlew just task rake msbuild ant bazel sbt', ofProject());
define('composer bundle', runsRest('exec', ofProject(byWords({ free: 'install,check,show,list,outdated,validate,dump-autoload,run-script,run,test', download: 'require,update,add', system: 'global *,config *' }))));
define('gem', byWords({ free: 'list,search,info,build,env', publish: 'push,yank,owner', download: 'install,update', system: 'uninstall', signIn: 'signin' }));
define('twine', always('publish'));

define('curl', (call) => web(call, CURL));
define('wget', (call) => web(call, WGET, true));
define('iwr invoke-webrequest irm invoke-restmethod', (call) => web(call, WEB_REQUEST));
define('ssh scp sftp ftp rsync nc ncat netcat telnet socat ssh-copy-id http https httpie send-mailmessage start-bitstransfer mail sendmail', always('send'));
const github = byWords({ free: 'pr view,pr list,pr status,pr diff,pr checks,pr checkout,issue view,issue list,issue status,repo view,repo list,repo clone,run view,run list,run watch,run download,release view,release list,release download,search *,workflow view,workflow list,label list,status,auth status,gist list,gist view,browse', secret: 'auth token', signIn: 'auth login,auth logout,auth refresh,auth setup-git' }, 'publish', '-R --repo');
const PLAIN_GH_API = /^(-[iqtp]|--(jq|template|paginate|slurp|cache|include|verbose|silent|preview)(=.*)?)$/;
define('gh', mayShowSecrets(/^auth status .*(-t|--show-token)/, (call) =>
  call.args[0] === 'api' && call.args.every((word) => word !== undefined && (!isOption(word) || PLAIN_GH_API.test(word))) ? [] : github(call)));
define('glab', byWords({ free: 'mr view,mr list,mr diff,issue view,issue list,repo view,ci status,ci view,ci list', signIn: 'auth login' }, 'publish', '-R --repo'));
const DOCKER_VALUES = '-f --file --context -H --host -p --project-name';
const docker = byWords({ free: 'ps,images,logs,version,info,build,stats,top,port,history,compose ps,compose logs,compose build,compose images,image ls,container ls,volume ls,network ls,buildx build', publish: 'push,image push,compose push', signIn: 'login,logout', download: 'pull,compose pull,image pull', system: 'rm,rmi,prune,system prune,volume rm,volume prune,network rm,image prune,image rm,container rm,container prune,compose down,compose rm,stop,kill' }, 'unclear', DOCKER_VALUES);
define('docker podman', mayShowSecrets(/^(\S+ )?inspect\b|^compose\b.* config( |$)/, (call) =>
  hasOption(call.args.slice(0, call.args.indexOf(operands(call.args, DOCKER_VALUES)[0])), '-H --host --context --url --connection') ? [asks('send', call.program)] : docker(call)));
define('kubectl', mayShowSecrets(/\bget\b.*[ ,]secrets?([ /.,]|$)/i, byWords({ free: 'get,describe,logs,version,explain,top,api-resources,cluster-info,diff' }, 'publish', '-n --namespace --context --kubeconfig')));
define('helm', byWords({ free: 'list,status,history,template,lint,show,search,get,version' }, 'publish'));
define('terraform tofu pulumi', mayShowSecrets(/^(output|show)\b.* --?(json|raw)|^output( -\S+)* [^-]/, byWords({ free: 'plan,validate,fmt,show,output,version,providers,graph,preview', secret: 'login' }, 'publish')));
define('aws gcloud az fly flyctl vercel netlify heroku firebase wrangler railway supabase doctl eb serverless sls cdk sam ansible ansible-playbook surge now', byWords({ free: 'version,--version,help,status,logs,apps list', signIn: 'login,logout,auth login,auth *,configure,sso login' }, 'publish'));

define('sudo su doas runas gsudo apt apt-get aptitude dpkg yum dnf rpm zypper pacman apk port snap flatpak service sc net netsh reg regedit setx shutdown reboot halt poweroff init telinit crontab at schtasks useradd userdel usermod adduser deluser groupadd groupdel passwd chsh visudo mount umount mkfs fdisk parted diskpart format bcdedit iptables nft ufw firewall-cmd sysctl modprobe insmod rmmod defaults spctl csrutil dism sfc powercfg tzutil timedatectl hostnamectl localectl ldconfig update-alternatives launchctl nvm fnm volta corepack rustup pyenv rbenv sdk', always('system'));
define('kill pkill killall taskkill stop-process spps', always('system'));
define('set-service start-service stop-service restart-service new-service remove-service restart-computer stop-computer set-executionpolicy install-module install-package install-packageprovider uninstall-module uninstall-package set-itemproperty new-itemproperty remove-itemproperty new-localuser register-scheduledtask unregister-scheduledtask enable-windowsoptionalfeature disable-windowsoptionalfeature', always('system'));
define('brew', byWords({ free: 'list,info,search,outdated,doctor,config,deps,leaves,--prefix,--version' }, 'system'));
define('choco winget scoop', byWords({ free: 'list,search,show,info,outdated' }, 'system'));
define('systemctl', byWords({ free: 'status,list-units,list-unit-files,is-active,is-enabled,show,cat' }, 'system'));
define('get-credential get-secret cmdkey security secret-tool pass gpg op bw vault', always('secret'));

const RUNS_OTHER_CODE = /^(PATH|PATHEXT|CDPATH|PWD|OLDPWD|IFS|ENV|BASH_ENV|SHELLOPTS|PROMPT_COMMAND|PS4|HOME|USERPROFILE|COMSPEC|EDITOR|VISUAL|PAGER|MANPAGER|LESSOPEN|SHELL|LD_\w+|DYLD_\w+|GIT_\w+|DOCKER_\w+|SSH_ASKPASS|NODE_OPTIONS|NODE_PATH|PYTHON\w+|PERL\w+|RUBY\w+|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|NPM_CONFIG_\w+|PSModulePath)$/i;
/** Whether a variable of this name decides which program or code runs. */
export const changesWhatRuns = (name: string): boolean => RUNS_OTHER_CODE.test(name);

/** The address of a database usually holds its password. */
const SECRET_VARIABLE = /(^|_)(api_?key|key|token|secret|password|passwd|credentials?|dsn|connection_?string)(_|$)|(^|_)(database|db|postgres(ql)?|pg|mysql|mongo(db)?|redis|amqp|rabbitmq)_(url|uri)$/i;

/** The name a program is listed under: without its folder and the ending Windows gives it. */
export function programName(word: string): string {
  return (word.split(/[\\/]/).at(-1) || word).replace(/\.(exe|cmd|bat|com|ps1)$/i, '').toLowerCase();
}

function programEffects(call: Omit<Call, 'program' | 'args'>, words: Word[]): Effect[] {
  const [word, ...args] = words;
  if (word === undefined) return [runsUnknown({ ...call, program: '' })];
  const program = programName(word);
  const isPath = /[\\/]/.test(word);
  const known = Object.hasOwn(listed, program) ? listed[program] : undefined;
  const inner: Call = { ...call, program, args };
  if (!isPath) return known ? known(inner) : [{ kind: 'asks', reason: 'unclear', about: program, canLast: true }];
  // A file of the project is the project's own, also when it is called like a program of the system.
  const isSystem = /^(\/(usr|bin|sbin|opt)\/|[a-z]:[\\/](windows|program files))/i.test(word);
  return known ? [...(isSystem ? [] : runsFile(inner, word)), ...known(inner)] : runsFile(inner, word);
}

/** Passes on some of the lines it gets, and no others. */
const KEEPS_LINES = setOf('grep egrep fgrep rg sort uniq head tail');

/** What may be running something that was just fetched. */
const mayRunDownload = (effect: Effect) => effect.kind === 'runs' || effect.kind === 'runsPackage' || (effect.kind === 'asks' && effect.reason === 'unclear');

/** Everything a line does, in the order it does it. */
export function lineEffects(line: string, grammar: ShellGrammar): Effect[] {
  const parts = readShellLine(line, grammar);
  if (!parts) return [asks('unclear')];
  try {
    return partEffects(parts, grammar);
  } catch (error) {
    // A command in a command in a command: too deep to follow.
    if (!(error instanceof RangeError)) throw error;
    return [asks('unclear')];
  }
}

function partEffects(parts: LinePart[], grammar: ShellGrammar): Effect[] {
  const effects: Effect[] = [];
  const set = new Set<string>();
  /** Where the blocks around a command begin. */
  const begun: number[] = [];
  let [lastRun, lastDownload] = [-1, -1];
  let isAfterDownload = false;
  let found: Word[] | undefined;
  for (const part of parts) {
    if (typeof part === 'string') {
      if (part !== 'close' && part !== 'end') begun.push(effects.length);
      else {
        const from = begun.pop()!;
        if (effects[from].kind === 'loop' && lastRun > from && lastDownload > lastRun) effects.push(asks('download'));
      }
      effects.push({ kind: part });
      found = undefined;
      continue;
    }
    if (!part.isAfterSuccess) effects.push({ kind: 'goesOn' });
    const isUnsetting = part.words[0] === 'unset';
    for (const name of [...part.sets, ...isUnsetting ? [] : part.changes]) if (name !== undefined && changesWhatRuns(name)) effects.push(asks('unclear', name));
    for (const name of part.uses) if (SECRET_VARIABLE.test(name) && !set.has(name)) effects.push(asks('secret', name));
    for (const name of part.sets) set.add(name);
    const about = programName(part.words[0] ?? '');
    const turns = turnsOf(part);
    const files = turns.flatMap(({ reads, writes }) => [...read(reads), ...change(writes)]);
    const ran = turns.map(({ words }) => words.length > 0 ? programEffects({ grammar, fed: part.fed, isSetting: part.sets.length > 0, found }, words) : []);
    // The shell opens the files first. It goes to one folder in each turn, not through all of them.
    const isGoing = ran.every(([first]) => first?.kind === 'goTo');
    const own: Effect[] = [...files, ...isGoing ? [{ kind: 'goTo' as const, paths: ran.flat().flatMap((effect) => effect.kind === 'goTo' ? effect.paths : []) }] : ran.flat()];
    if (about === 'find') found = turns.flatMap(({ words }) => foundBy(words.slice(1)));
    else if (part.fed !== 'pipe' || !KEEPS_LINES.has(about)) found = undefined;
    for (const effect of own) {
      if (effect.kind === 'downloads') {
        isAfterDownload = true;
        lastDownload = effects.length;
      }
      if (mayRunDownload(effect)) lastRun = effects.length;
      if (isAfterDownload && mayRunDownload(effect)) effects.push(asks('download', about));
      else if (effect.kind === 'read' && effect.path === undefined) effects.push(asks('unclear', about));
      else effects.push(effect);
    }
  }
  return effects;
}

const TWO_WORDS = setOf('gh glab aws gcloud az fly flyctl kubectl helm');
const TWO_AFTER = setOf('run run-script compose nuget container image volume network system tool');
const INTERPRETERS = setOf('node nodejs python python3 py ruby php perl deno bun tsx ts-node lua rscript julia');
const NO_SUBCOMMAND = setOf('curl wget iwr irm invoke-webrequest invoke-restmethod ssh scp sftp ftp rsync http https');
/** These can do everything, whatever stands behind them. */
const NEVER_FOR_GOOD = setOf('sudo su doas runas gsudo bash sh zsh dash ash ksh fish pwsh powershell cmd eval source . iex invoke-expression invoke-command icm env xargs find command builtin exec time nohup timeout start start-process open');
/** Programs without subcommands: their first word is a file. */
const WHOLE_PROGRAMS = new Set<Rule>([reads, looks, names, greps, nothing, removesAll, copies, moves, changesAll, rewrites]);
/** Options that say where something happens. */
const SAYS_WHERE = '-C --git-dir --work-tree -R --repo --repository --registry --index --source --context --kubeconfig --prefix --dir --cwd --host --hostname';
/** With an option, the same words of these reach another app, account, machine or everything at once. Only the listed ones do not. */
const REACHES_FAR = setOf('aws gcloud az fly flyctl vercel netlify heroku firebase wrangler railway supabase doctl eb serverless sls cdk sam ansible ansible-playbook surge now kubectl helm terraform tofu pulumi docker podman twine');
const REACHES_THE_SAME = /^(-[dfmqy]|--(auto-approve|build|debug|detach|file|filename|install|json|local-only|message|no-cache|now|quiet|remote-only|verbose|wait|yes)(=.*)?)$/;
/** Behind these words stands a whole command, or what a new machine gets to see of this computer. */
const RUNS_ANYTHING = setOf('run exec create ssh debug cp');
const PLAIN_PUSH = /^(-[unqv]+|--(set-upstream|tags|follow-tags|quiet|verbose|progress|porcelain|dry-run))$/;

/** A push to where this project lives, or to another remote by name. Overwriting and deleting there are asked about every time. */
function pushPattern(args: Word[]): string | undefined {
  const [remote = 'origin', ...branches] = operands(args);
  const isPlain = args.every((word) => word !== undefined && (!isOption(word) || PLAIN_PUSH.test(word)));
  if (!isPlain || !/^\w[\w.-]*$/.test(remote) || branches.some((branch) => /^[:+]/.test(branch!))) return undefined;
  return remote === 'origin' ? 'git push' : `git push ${remote}`;
}

const SOMEWHERE_ELSE = /:\/\/|^[^/]*@[^/]*:|^[\\/~]|(^|[\\/])\.\.([\\/]|$)/;
/** The value of an option may follow at once: `--target=…`, `-t…`. */
const leadsElsewhere = (word: string) => SOMEWHERE_ELSE.test(word) || SOMEWHERE_ELSE.test(/^-(?:[^=]*=|\w)(.*)$/.exec(word)?.[1] ?? '');

/**
 * What of a line can be allowed for good: a program with its subcommand ("git push"), or with the address it talks to.
 * Nothing for a line with a second command in it, and nothing for a program that runs whatever it is given.
 */
export function lastingPattern(line: string, grammar: ShellGrammar): string | undefined {
  const parts = readShellLine(line, grammar);
  const only = parts?.length === 1 ? parts[0] : undefined;
  if (!only || typeof only === 'string' || only.sets.length > 0 || only.fed || only.words.length === 0 || only.words[0] === undefined || /[\\/]/.test(only.words[0])) return undefined;
  const program = programName(only.words[0]);
  if (NEVER_FOR_GOOD.has(program) || (INTERPRETERS.has(program) && isOption(only.words[1]))) return undefined;
  if (WHOLE_PROGRAMS.has(listed[program])) return program;
  if (hasOption(only.words, SAYS_WHERE)) return undefined;
  const words = operands(only.words.slice(1));
  if (program === 'git' && words[0] === 'push') return only.words[1] === 'push' ? pushPattern(only.words.slice(2)) : undefined;
  if (NO_SUBCOMMAND.has(program)) {
    const hosts = [...new Set(words.map((word) => word && /[.:]/.test(word) ? addressOf(word.replace(/^[^/@]*@/, ''))?.host : undefined).filter(Boolean))];
    return hosts.length === 1 ? `${program} ${hosts[0]}` : undefined;
  }
  if (only.words.some((word) => word === undefined || leadsElsewhere(word)) || (program === 'gh' && words[0] === 'api')) return undefined;
  if (REACHES_FAR.has(program) && (words.some((word) => RUNS_ANYTHING.has(word!)) || only.words.some((word) => isOption(word) && !REACHES_THE_SAME.test(word!)))) return undefined;
  if (words.length === 0) return program;
  const isDeep = TWO_WORDS.has(program) || TWO_AFTER.has(words[0]!);
  // Before its subcommand an option may have a value, and then nobody knows here which word is which.
  const named = only.words.slice(1, isDeep && words.length > 1 ? 3 : 2);
  if (!named.every((word) => /^\w[\w:.@+-]*$/.test(word!))) return undefined;
  // An image goes to the place its name says, whatever its tag is.
  const image = /^(docker|podman)$/.test(program) && named.at(-1) === 'push' && words[0] !== 'compose' ? words.at(-1)!.replace(/[:@][^/]*$/, '') : undefined;
  return [program, ...named, ...(image ? [image] : [])].join(' ');
}
