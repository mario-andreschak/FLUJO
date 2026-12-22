// Which repository files a script or test uses, read from its syntax tree: the modules it imports, and the files it
// names by path to start, preload or read (`new URL('./release.mjs', import.meta.url)`,
// `path.join(ROOT, 'scripts', 'x.mjs')`, `node scripts/x.mjs`). Comments do not count, and neither does a path
// below a folder made at run time. `node scripts/test-related.mjs` follows these from a test to what it starts.
import path from 'node:path';
import ts from 'typescript';

const PARSED = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.ts', '/index.tsx', '/index.js', '/index.mjs', '/index.cjs'];
const SAME_PATH = new Set(['fileURLToPath', 'pathToFileURL', 'realpathSync', 'native', 'normalize', 'String', 'toString']);
const SAME_PATH_PROPERTIES = new Set(['href', 'pathname']);
const PATH_WORDS = /[^\s'"`=,;()<>|&]+/g;
const RUNNABLE = /\.[cm]?js$/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const LAUNCHERS = /^(?:spawn|exec|fork|Worker$)/;
/** The app's own code: it runs only after a build or through a loader, so what a script starts is followed up to it. */
const APP_CODE = 'src/';

const at = (absolute) => ({ absolute });
const words = (text) => ({ text });

/** The name of the called function: `join` for both `join()` and `path.join()`. */
function calledName(node) {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
}

/** A call that starts a program: `spawn(...)`, `fork(...)`, `new Worker(...)`, or any helper given `process.execPath`. */
function isLaunch(node) {
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return false;
  return LAUNCHERS.test(calledName(node))
    || (node.arguments ?? []).some((argument) => ts.isPropertyAccessExpression(argument) && argument.name.text === 'execPath');
}

const isImportMeta = (node) => ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword;

function moduleSpecifier(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  const loads = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');
  return loads ? node.arguments[0] : undefined;
}

/** Joins path parts as far as they are known: `known` is false once a part only exists at run time. */
function joinParts(parts, fromRoot) {
  let current = fromRoot ? at('/') : words('');
  for (const part of parts) {
    if (!part) return { value: current, known: false };
    if (part.absolute !== undefined) current = part;
    else if (current.absolute !== undefined) current = at(path.posix.resolve(current.absolute, part.text));
    else current = words(path.posix.join(current.text, part.text));
  }
  return { value: current, known: true };
}

/**
 * @param {string} file path from the repository root, with forward slashes
 * @param {string} text its content
 * @param {(candidate: string) => boolean} exists whether that path is a file of the repository
 * @returns {{ imports: string[], names: string[], starts: string[] }} files it imports, files it names in any string or
 * path, and the scripts among those that it gives to a program launcher or names by a full path
 */
export function referencesOf(file, text, exists) {
  if (!PARSED.test(file)) return { imports: [], names: [], starts: [] };
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  const self = `/${file}`;
  const constants = new Map();
  const imports = new Set();
  const names = new Set();
  const starts = new Set();
  const folders = new Set();
  const bare = new Set();

  const resolveModule = (absolute) => {
    const target = absolute.slice(1);
    return [...EXTENSIONS.map((extension) => target + extension), target.replace(/\.js$/, '.ts'), target.replace(/\.js$/, '.tsx')].find(exists);
  };
  const specifierPath = (specifier) => {
    if (specifier.startsWith('.')) return path.posix.resolve(path.posix.dirname(self), specifier);
    return specifier.startsWith('@/') ? `/src/${specifier.slice(2)}` : null;
  };

  const evaluating = new Set();
  function evaluate(node) {
    if (!node) return null;
    if (ts.isStringLiteralLike(node)) return words(node.text);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node)) return evaluate(node.expression);
    if (ts.isTemplateExpression(node)) return evaluateTemplate(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return glue(evaluate(node.left), evaluate(node.right));
    if (ts.isIdentifier(node)) return evaluateName(node.text);
    if (ts.isPropertyAccessExpression(node)) {
      if (isImportMeta(node.expression)) return node.name.text === 'dirname' ? at(path.posix.dirname(self)) : at(self);
      return SAME_PATH_PROPERTIES.has(node.name.text) ? evaluate(node.expression) : null;
    }
    if (ts.isNewExpression(node)) return calledName(node) === 'URL' ? evaluateUrl(node.arguments ?? []) : null;
    return ts.isCallExpression(node) ? evaluateCall(node) : null;
  }
  function evaluateName(name) {
    if (name === '__filename') return at(self);
    if (name === '__dirname') return at(path.posix.dirname(self));
    if (!constants.has(name) || evaluating.has(name)) return null;
    evaluating.add(name);
    try { return evaluate(constants.get(name)); } finally { evaluating.delete(name); }
  }
  function glue(left, right) {
    if (!left || right?.text === undefined) return null;
    return left.absolute === undefined ? words(left.text + right.text) : at(path.posix.normalize(left.absolute + right.text));
  }
  function evaluateTemplate(node) {
    let value = words(node.head.text);
    for (const span of node.templateSpans) {
      const inserted = evaluate(span.expression);
      if (inserted?.absolute !== undefined && value?.text === '') value = inserted;
      else value = glue(value, inserted);
      value = glue(value, words(span.literal.text));
    }
    return value;
  }
  function evaluateUrl([target, base]) {
    const relative = evaluate(target);
    const from = evaluate(base);
    if (relative?.absolute !== undefined) return relative;
    if (relative?.text === undefined || from?.absolute === undefined) return null;
    return at(path.posix.resolve(path.posix.dirname(from.absolute), relative.text));
  }
  function evaluateCall(node) {
    const name = calledName(node);
    const callee = node.expression;
    if (name === 'cwd') return at('/');
    if (name === 'join' || name === 'resolve') {
      if (ts.isPropertyAccessExpression(callee) && (isImportMeta(callee.expression) || callee.expression.text === 'require')) {
        const specifier = evaluate(node.arguments[0]);
        const target = specifier?.text === undefined ? null : specifierPath(specifier.text);
        return target ? at(target) : null;
      }
      const { value, known } = joinParts(node.arguments.map(evaluate), name === 'resolve');
      return known ? value : null;
    }
    if (name === 'dirname') {
      const inner = evaluate(node.arguments[0]);
      return inner?.absolute === undefined ? null : at(path.posix.dirname(inner.absolute));
    }
    if (!SAME_PATH.has(name)) return null;
    return node.arguments.length ? evaluate(node.arguments[0]) : ts.isPropertyAccessExpression(callee) ? evaluate(callee.expression) : null;
  }

  function nameFile(absolute, launched, computed = false) {
    const target = absolute.slice(1);
    if (!exists(target)) folders.add(absolute);
    else if (target !== file || launched) {
      names.add(target);
      if (RUNNABLE.test(target) && (launched || (computed && !TEST_FILE.test(target)))) starts.add(target);
    }
  }
  function nameText(value, launched) {
    for (const [word] of value.matchAll(PATH_WORDS)) {
      if (!word.includes('/')) {
        if (PARSED.test(word)) bare.add(word);
        continue;
      }
      nameFile(path.posix.resolve('/', word.replace(/^\/+/, '')), launched);
      if (word.startsWith('.')) nameFile(path.posix.resolve(path.posix.dirname(self), word), launched);
    }
  }
  function collectConstants(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !constants.has(node.name.text)) {
      constants.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, collectConstants);
  }
  function visit(node, insideLaunch) {
    const launched = insideLaunch || isLaunch(node);
    const specifier = moduleSpecifier(node);
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const target = specifierPath(specifier.text);
      const found = target && resolveModule(target);
      if (found) imports.add(found);
      return;
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) nameText(node.text, launched);
    else if (ts.isExpression(node)) {
      const value = evaluate(node);
      if (value?.absolute !== undefined) {
        nameFile(value.absolute, launched, true);
        return;
      }
      if (value?.text !== undefined) nameText(value.text, launched);
      else if (ts.isCallExpression(node) && ['join', 'resolve'].includes(calledName(node))) nameParts(node.arguments, launched);
    }
    ts.forEachChild(node, (child) => visit(child, launched));
  }
  /** `path.join(someRoot, 'scripts', 'x.mjs')`: the known end of a path whose start is only known at run time. */
  function nameParts(args, launched) {
    const parts = args.map(evaluate);
    const lastUnknown = parts.findLastIndex((part) => !part);
    const lead = joinParts(parts.slice(0, parts.indexOf(null)), false).value;
    if (lead.absolute !== undefined) folders.add(lead.absolute);
    const tail = joinParts(parts.slice(lastUnknown + 1), false).value;
    if (tail.text?.includes('/')) nameText(tail.text, launched);
  }

  collectConstants(source);
  visit(source, false);
  for (const folder of folders) for (const name of bare) {
    const target = path.posix.join(folder, name).slice(1);
    if (exists(target)) names.add(target);
  }
  return { imports: [...imports], names: [...names], starts: [...starts] };
}

/**
 * For each test, how it reaches a changed file through a script it starts or preloads: the scripts it names itself, the
 * ones started by code it loads, everything those import, and the scripts those start in turn. A test that only imports
 * its way to the change is not listed; it runs in the same process and the import rules of test-related cover it.
 * @param {string[]} suites
 * @param {Iterable<string>} changed
 * @param {{ read: (file: string) => string, exists: (file: string) => boolean, fixtures?: boolean }} repository
 * `fixtures` also counts any other changed file the test names, such as a workflow or JSON file it reads
 * @returns {Map<string, string[]>} test to the files on the way, ending in the changed one
 */
export function reachedThroughStarts(suites, changed, { read, exists, fixtures = false }) {
  const wanted = new Set(changed);
  const known = new Map();
  const references = (file) => {
    if (!known.has(file)) known.set(file, referencesOf(file, read(file), exists));
    return known.get(file);
  };
  const reached = new Map();
  for (const suite of suites) {
    const chain = chainToChange(suite, wanted, references, fixtures);
    if (chain) reached.set(suite, chain);
  }
  return reached;
}

function chainToChange(suite, wanted, references, fixtures) {
  const own = references(suite);
  const loaded = new Set([suite]);
  for (const file of loaded) for (const next of references(file).imports) if (!next.startsWith(APP_CODE)) loaded.add(next);

  const from = new Map();
  const startedBy = new Map();
  const follow = (file, parent) => { if (!file.startsWith(APP_CODE) && !from.has(file)) from.set(file, parent); };
  for (const file of own.names) if (RUNNABLE.test(file) && !TEST_FILE.test(file)) follow(file, null);
  for (const file of loaded) for (const started of references(file).starts) {
    if (started === suite) continue;
    if (file !== suite && !from.has(started)) startedBy.set(started, file);
    follow(started, null);
  }
  for (const [file] of from) {
    if (wanted.has(file)) {
      const chain = [file];
      for (let parent = from.get(file); parent; parent = from.get(parent)) chain.unshift(parent);
      return startedBy.has(chain[0]) ? [startedBy.get(chain[0]), ...chain] : chain;
    }
    const { imports, starts } = references(file);
    for (const next of [...imports, ...starts]) follow(next, file);
  }
  const fixture = fixtures && own.names.find((file) => wanted.has(file) && !file.startsWith(APP_CODE) && !TEST_FILE.test(file));
  return fixture ? [fixture] : null;
}
