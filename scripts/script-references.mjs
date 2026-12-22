// Which repository files a script or test uses, read from its syntax tree: the modules it loads, the scripts it starts
// (by path, through `npm run <name>` or from a shell script), and the files and folders it names to read. Comments do
// not count, and neither does a path below a folder made at run time. `node scripts/test-related.mjs` follows these
// from a test to everything it uses. What each expression stands for is worked out in scripts/script-paths.mjs.
import path from 'node:path';
import ts from 'typescript';
import { PARSED, SAME_PATH, WILD, calledName, joinParts, parsedModule } from './script-paths.mjs';

const SHELL = /\.(?:sh|ps1|cmd|bat)$/;
const PATH_WORDS = /[^\s'"`=,;()<>|&]+/g;
const RUNNABLE = /\.(?:[cm]?[jt]s|sh|ps1|cmd|bat)$/;
const TEST_FILE = /\.tests?\.(?:[cm]?[jt]sx?|sh|ps1)$/i;
const FILE_NAME = /\.\w+$/;
/** Text that starts a program; a path in any other sentence is only mentioned. */
const COMMAND = /\b(?:node|npx|tsx|bash|sh|pwsh|powershell)\b|--(?:import|require)\b/;
const LAUNCHERS = /^(?:spawn|exec|fork|Worker$)/;
const READERS = new Set(['readFileSync', 'readFile', 'createReadStream', 'existsSync', 'statSync', 'stat', 'lstatSync', 'lstat', 'accessSync', 'access']);
const LISTERS = new Set(['readdirSync', 'readdir', 'opendirSync', 'opendir', 'cpSync', 'cp']);
const NPM_RUN = /\bnpm(?:\.cmd)? run ([\w:.-]+)(?:[^&|;]*?\s(?:-w|--workspace)[ =](\S+))?/g;
const SHELL_COMMENT = /^\s*(?:#|::|rem\s).*$/gim;
const UNKNOWN_START = new RegExp(`^${WILD}+/`);
const ANY_UNKNOWN = new RegExp(`${WILD}+`);
const LEADING_VARIABLE = /^(?:\$\{?[\w:]+\}?|%\w+%)\//;
/** The app's own code: it runs only after a build or through a loader, so what a script uses is followed up to it. */
const APP_CODE = 'src/';
/** How a file is used, weakest first: mentioned in a sentence or as an expected result, only read, named by path, or started. */
const [MENTION, READ, USE, START] = [0, 1, 2, 3];

/** A call that starts a program: `spawn(...)`, `fork(...)`, `new Worker(...)`, or any helper given `process.execPath`. */
function isLaunch(node) {
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return false;
  return LAUNCHERS.test(calledName(node))
    || (node.arguments ?? []).some((argument) => ts.isPropertyAccessExpression(argument) && argument.name.text === 'execPath');
}

/** `assert.equal(...)`: a path among what it compares is an expected result, unless another call is given that path. */
function isAssertion(node) {
  const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.expression : node.expression;
  return ts.isIdentifier(callee) && callee.text === 'assert';
}

/** Whether this call only builds a path, as `path.join()` and `new URL()` do. */
const buildsPath = (node) => SAME_PATH.has(calledName(node)) || ['join', 'resolve', 'dirname'].includes(calledName(node));

function contains(node, matches) {
  return matches(node) || Boolean(ts.forEachChild(node, (child) => contains(child, matches) || undefined));
}

const isReading = (node) => ts.isCallExpression(node) && READERS.has(calledName(node));

/** This file's own helpers that read what they are given and start nothing, such as `const read = (file) => readFileSync(...)`. */
function readingHelpers(source) {
  const helpers = new Set();
  const visit = (node) => {
    const named = ts.isFunctionDeclaration(node) ? node
      : ts.isVariableDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) ? node : null;
    if (named?.name && ts.isIdentifier(named.name) && contains(named, isReading) && !contains(named, isLaunch)) helpers.add(named.name.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return helpers;
}

/**
 * A repository to follow references in.
 * @param {{ files: Iterable<string>, read: (file: string) => string }} checkout its files, with forward slashes, and their content
 */
export function scriptRepository({ files, read }) {
  const known = new Set(files);
  const folders = new Map();
  for (const file of known) {
    let folder = path.posix.dirname(file);
    if (folders.has(folder)) folders.get(folder).push(file);
    else folders.set(folder, [file]);
    for (folder = path.posix.dirname(folder); !folders.has(folder); folder = path.posix.dirname(folder)) folders.set(folder, []);
  }
  const modules = new Map();
  const references = new Map();
  const npmScripts = new Map();
  let workspaces;

  const manifest = (file) => {
    try { return JSON.parse(read(file) || '{}'); } catch { return {}; }
  };
  /** The scripts of package.json, or of the workspace package with this name or folder. */
  const scriptsOf = (workspace) => {
    if (!workspace) return { folder: '', scripts: manifest('package.json').scripts ?? {} };
    workspaces ??= [...known].filter((file) => file.endsWith('/package.json') && !file.includes('node_modules/'))
      .map((file) => ({ folder: `${path.posix.dirname(file)}/`, ...manifest(file) }));
    const found = workspaces.find((entry) => entry.name === workspace || entry.folder === `${workspace.replace(/^\.\//, '')}/`);
    return { folder: found?.folder ?? '', scripts: found?.scripts ?? {} };
  };

  const repository = {
    exists: (file) => known.has(file),
    read,
    moduleOf(file) {
      if (!modules.has(file)) modules.set(file, PARSED.test(file) ? parsedModule(file, read(file), repository) : null);
      return modules.get(file);
    },
    references(file) {
      if (!references.has(file)) references.set(file, SHELL.test(file) ? shellReferences(file, read(file), repository) : moduleReferences(file, repository));
      return references.get(file);
    },
    inFolder: (folder) => folders.get(folder || '.') ?? [],
    isFolder: (folder) => folders.has(folder),
    below: (folder) => [...known].filter((file) => !folder || file.startsWith(`${folder}/`)),
    /** The scripts `npm run <name>` starts, through any npm script it calls in turn. */
    npmScript(name, workspace = '') {
      const key = `${workspace} ${name}`;
      if (!npmScripts.has(key)) {
        npmScripts.set(key, []);
        const { folder, scripts } = scriptsOf(workspace);
        const command = String(scripts[name] ?? '');
        const own = [...command.matchAll(PATH_WORDS)].map(([word]) => path.posix.join(folder, word)).filter((file) => known.has(file) && RUNNABLE.test(file));
        const nested = [...command.matchAll(NPM_RUN)].flatMap(([, next, inside]) => repository.npmScript(next, inside ?? workspace));
        npmScripts.set(key, [...new Set([...own, ...nested])].filter((file) => !TEST_FILE.test(file)));
      }
      return npmScripts.get(key);
    },
  };
  return repository;
}

/** A shell script starts or reads the files it names, from the repository root or beside itself, after any `$ROOT/`. */
function shellReferences(file, text, { exists, npmScript }) {
  const names = new Set();
  const code = text.replace(SHELL_COMMENT, '').replaceAll('\\', '/');
  for (const [word] of code.matchAll(PATH_WORDS)) {
    const plain = word.replace(LEADING_VARIABLE, '');
    for (const target of [path.posix.join(plain), path.posix.join(path.posix.dirname(file), plain)]) if (target !== file && exists(target)) names.add(target);
  }
  const starts = [...[...names].filter((name) => RUNNABLE.test(name) && !TEST_FILE.test(name)), ...[...code.matchAll(NPM_RUN)].flatMap(([, name, workspace]) => npmScript(name, workspace))];
  return { imports: [], names: [...new Set([...names, ...starts])], folders: [], handed: [], listsGivenFolder: false, testsRun: [], uses: starts, starts };
}

/**
 * What one file uses:
 * - `imports`: files it loads as modules
 * - `names`: files it reads, lists or names, except in a sentence or an expected result, and except tests and app code
 *   that only appear in a text
 * - `uses`: the scripts it names that are not only read; `starts`: those it gives to a program or names by a full path
 * - `folders`: repository folders it names; `listsGivenFolder`: whether it lists a folder that is only known at run time
 * - `handed`: folders it hands to an imported `helper`
 * - `testsRun`: test files it hands to Node's test runner
 */
function moduleReferences(file, repository) {
  const parsed = repository.moduleOf(file);
  if (!parsed) return { imports: [], names: [], folders: [], handed: [], listsGivenFolder: false, testsRun: [], uses: [], starts: [] };
  const { source, folder: ownFolder, evaluate, importedFile, importedFrom, mentions } = parsed;
  const { exists } = repository;
  const imports = new Set();
  const strengths = new Map();
  const folders = new Set();
  const bare = new Set();
  const quoted = new Set();
  const patterns = new Map();
  const read = new Set();
  const handed = [];
  let listsGivenFolder = false;
  const helpers = readingHelpers(source);

  const name = (target, strength) => strengths.set(target, Math.max(strength, strengths.get(target) ?? MENTION));
  const readAll = (targets) => {
    for (const target of targets) if (target !== file) {
      read.add(target);
      name(target, READ);
    }
  };
  function nameFile(absolute, strength, computed = false) {
    if (absolute.includes(WILD)) {
      patterns.set(absolute, Math.max(strength, patterns.get(absolute) ?? MENTION));
      return;
    }
    const target = absolute.slice(1);
    if (!exists(target)) folders.add(absolute);
    else if (target !== file || strength === START) {
      if (computed || strength === READ) read.add(target);
      name(target, strength === USE && computed && RUNNABLE.test(target) && !TEST_FILE.test(target) ? START : strength);
    }
  }
  function nameText(value, outer) {
    const strength = outer === USE && /\s/.test(value.trim()) && !COMMAND.test(value) ? MENTION : outer;
    if (strength === START) for (const [, script, workspace] of value.matchAll(NPM_RUN)) startNpmScript(script, workspace);
    for (const [found] of value.replaceAll('\\', '/').matchAll(PATH_WORDS)) {
      if (!found.includes('/')) {
        if (FILE_NAME.test(found)) bare.add(found);
        continue;
      }
      const word = found.replace(UNKNOWN_START, '');
      if (word !== found) bare.add(word);
      nameFile(path.posix.resolve('/', word.replace(/^\/+/, '')), strength);
      if (word.startsWith('.')) nameFile(path.posix.resolve(ownFolder, word), strength);
    }
  }
  function startNpmScript(script, workspace) {
    for (const target of repository.npmScript(script, workspace)) name(target, START);
  }
  function listFolder(node) {
    const folder = evaluate(node.arguments[0])?.absolute;
    if (folder === undefined || folder.includes(WILD)) {
      listsGivenFolder = true;
      return;
    }
    const recursive = calledName(node).startsWith('cp') || (node.arguments[1]?.properties ?? []).some((property) => property.name?.text === 'recursive');
    readAll(recursive ? repository.below(folder.slice(1)) : repository.inFolder(folder.slice(1)));
  }
  /** `path.join(someRoot, 'scripts', 'x.mjs')`: the known end of a path whose start is only known at run time. */
  function nameParts(args, strength) {
    const parts = args.map(evaluate);
    const lastUnknown = parts.findLastIndex((part) => !part);
    const lead = joinParts(parts.slice(0, parts.indexOf(null)), false).value;
    if (lead.absolute !== undefined) folders.add(lead.absolute);
    const tail = joinParts(parts.slice(lastUnknown + 1), false).value;
    if (tail.text?.includes('/')) nameText(tail.text, strength);
  }
  /** A constant counts where it is used, so one that is only read is not taken for a script that is started. */
  const countsWhereUsed = (node) => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
    && evaluate(node.initializer)?.absolute !== undefined && mentions.get(node.name.text) > 1;

  function strengthInside(call, outer) {
    if (READERS.has(calledName(call)) || (ts.isIdentifier(call.expression) && helpers.has(call.expression.text))) return READ;
    if (isAssertion(call)) return MENTION;
    return buildsPath(call) ? outer : USE;
  }

  function visit(node, outer) {
    const strength = isLaunch(node) ? START : [USE, MENTION].includes(outer) && ts.isCallExpression(node) ? strengthInside(node, outer) : outer;
    const loaded = importedFile(node);
    if (loaded) imports.add(loaded);
    if (loaded !== null || countsWhereUsed(node)) return;
    if (ts.isCallExpression(node)) {
      if (LISTERS.has(calledName(node))) listFolder(node);
      const helper = ts.isIdentifier(node.expression) && importedFrom(node.expression.text);
      const folder = helper ? evaluate(node.arguments[0])?.absolute?.slice(1) : undefined;
      if (folder && repository.isFolder(folder)) handed.push({ folder, helper });
    }
    if (ts.isArrayLiteralExpression(node) && strength === START) {
      const run = node.elements.findIndex((element) => ts.isStringLiteralLike(element) && element.text === 'run');
      const script = run === -1 ? undefined : node.elements[run + 1];
      if (script && ts.isStringLiteralLike(script)) startNpmScript(script.text);
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      quoted.add(node.text);
      nameText(node.text, strength);
    } else if (ts.isExpression(node)) {
      const value = evaluate(node);
      if (value?.absolute !== undefined) {
        nameFile(value.absolute, strength, true);
        if (!value.absolute.includes(WILD)) return;
      } else if (value?.text !== undefined) nameText(value.text, strength);
      else if (ts.isCallExpression(node) && ['join', 'resolve'].includes(calledName(node))) nameParts(node.arguments, strength);
    }
    ts.forEachChild(node, (child) => visit(child, strength));
  }

  visit(source, USE);
  const namedFolders = [...folders].map((folder) => folder.slice(1)).filter((folder) => !folder || repository.isFolder(folder));
  for (const folder of namedFolders) for (const word of bare) {
    const target = folder ? `${folder}/${word}` : word;
    if (exists(target)) name(target, USE);
  }
  for (const [pattern, strength] of patterns) for (const target of matching(pattern, quoted, repository)) if (target !== file) name(target, strength);
  const names = [...strengths.keys()].filter((target) => strengths.get(target) > MENTION && (read.has(target) || !(TEST_FILE.test(target) || target.startsWith(APP_CODE))));
  const scripts = [...strengths.keys()].filter((target) => RUNNABLE.test(target));
  return {
    imports: [...imports],
    names,
    folders: namedFolders.filter(Boolean),
    handed,
    listsGivenFolder,
    testsRun: quoted.has('--test') ? [...strengths.keys()].filter((target) => TEST_FILE.test(target)) : [],
    uses: scripts.filter((target) => strengths.get(target) > READ && !TEST_FILE.test(target)),
    starts: scripts.filter((target) => strengths.get(target) === START),
  };
}

/** Files a path with one run-time part can be: `workflows/${name}.yml` is each workflow the same file names in a string. */
function matching(pattern, quoted, { exists }) {
  const [start, end, ...more] = pattern.slice(1).split(ANY_UNKNOWN);
  return more.length || !(start || end) ? [] : [...quoted].map((part) => start + part + end).filter(exists);
}

/**
 * For each test, how it reaches a changed file: through the modules it loads, the scripts it starts or preloads, what
 * those load and start in turn, and the files any of them names by path.
 * @param {string[]} suites
 * @param {Iterable<string>} changed
 * @param {ReturnType<typeof scriptRepository>} repository
 * @param {{ wide?: boolean }} [options] `wide: false` leaves out app code the test's helpers import and folders it lists,
 * which most Jest suites reach
 * @returns {Map<string, string[]>} test to the files on the way, ending in the changed one
 */
export function reachedFiles(suites, changed, { references }, { wide = true } = {}) {
  const wanted = new Set(changed);
  const reached = new Map();
  for (const suite of suites) {
    const chain = chainToChange(suite, wanted, references, wide);
    if (chain) reached.set(suite, chain);
  }
  return reached;
}

/** A changed file below a folder the test names, when it lists whatever folder it is given or hands it to a helper that does. */
function inGivenFolder(suite, wanted, references) {
  const { folders, handed, listsGivenFolder } = references(suite);
  const listed = listsGivenFolder ? folders : handed.filter(({ helper }) => references(helper).listsGivenFolder).map(({ folder }) => folder);
  return listed.length ? [...wanted].find((target) => listed.some((folder) => target.startsWith(`${folder}/`))) : undefined;
}

function chainToChange(suite, wanted, references, wide) {
  const from = new Map([[suite, null]]);
  const chainTo = (file) => {
    const chain = [];
    for (let step = file; step !== suite; step = from.get(step)) chain.unshift(step);
    return chain;
  };
  let named = null;
  for (const [file] of from) {
    if (file !== suite && wanted.has(file) && (wide || !file.startsWith(APP_CODE))) return chainTo(file);
    if (file.startsWith(APP_CODE)) continue;
    const { imports, names, uses, starts } = references(file);
    if (!named) {
      const read = names.find((target) => wanted.has(target))
        ?? (wide && file === suite ? inGivenFolder(suite, wanted, references) : undefined);
      if (read) named = [...chainTo(file), read];
    }
    for (const next of [...imports, ...(file === suite ? uses : []), ...starts]) if (!from.has(next)) from.set(next, file);
  }
  return named;
}

/** The test files this script hands to Node's test runner, itself or through what it loads and starts. */
export function testsRunBy(script, { exists, references }) {
  const seen = new Set(exists(script) ? [script] : []);
  for (const file of seen) if (!file.startsWith(APP_CODE)) for (const next of [...references(file).imports, ...references(file).starts]) seen.add(next);
  return [...new Set([...seen].filter((file) => !file.startsWith(APP_CODE)).flatMap((file) => references(file).testsRun))];
}
