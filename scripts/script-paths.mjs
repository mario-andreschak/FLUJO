// Works out which path an expression in a script stands for, from its syntax tree: `path.join(ROOT, 'scripts', 'x.mjs')`,
// `new URL('./x.mjs', import.meta.url)`, template strings, constants, and constants another module exports. A part that
// only exists at run time becomes WILD. Used by scripts/script-references.mjs.
import path from 'node:path';
import ts from 'typescript';

export const PARSED = /\.(?:[cm]?[jt]s|[jt]sx)$/;
/** Stands for a part of a path that is only known at run time. */
export const WILD = '\u0001';
const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.ts', '/index.tsx', '/index.js', '/index.mjs', '/index.cjs'];
export const SAME_PATH = new Set(['fileURLToPath', 'pathToFileURL', 'realpathSync', 'native', 'normalize', 'String', 'toString']);
const SAME_PATH_PROPERTIES = new Set(['href', 'pathname']);

const at = (absolute) => ({ absolute });
const words = (text) => ({ text });

/** The name of the called function: `join` for both `join()` and `path.join()`. */
export function calledName(node) {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
}

const isImportMeta = (node) => ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword;
const isCreateRequire = (node) => Boolean(node) && ts.isCallExpression(node) && calledName(node) === 'createRequire';

/** Joins path parts as far as they are known: `known` is false once a part only exists at run time. */
export function joinParts(parts, fromRoot) {
  let current = fromRoot ? at('/') : words('');
  for (const part of parts) {
    if (!part) return { value: current, known: false };
    if (part.absolute !== undefined) current = part;
    else if (current.absolute !== undefined) current = at(path.posix.resolve(current.absolute, part.text));
    else current = words(path.posix.join(current.text, part.text));
  }
  return { value: current, known: true };
}

/** `left + right`, with WILD for a side that is only known at run time. */
function glue(left, right) {
  const end = right?.text ?? WILD;
  if (left?.absolute !== undefined) return at(path.posix.normalize(left.absolute + end));
  return words((left ? left.text : WILD) + end);
}

function collect(source) {
  const constants = new Map();
  const imported = new Map();
  const mentions = new Map();
  const visit = (node) => {
    if (ts.isIdentifier(node)) mentions.set(node.text, (mentions.get(node.text) ?? 0) + 1);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !constants.has(node.name.text)) {
      constants.set(node.name.text, node.initializer);
    }
    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
      for (const { name, propertyName } of node.importClause.namedBindings.elements) {
        imported.set(name.text, { specifier: node.moduleSpecifier.text, name: (propertyName ?? name).text });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { constants, imported, mentions };
}

/**
 * One parsed file and the paths its expressions stand for. Paths are absolute from the repository root (`/scripts/x.mjs`).
 * @param {string} file path from the repository root, with forward slashes
 * @param {string} text its content
 * @param {{ exists: (file: string) => boolean, moduleOf: (file: string) => object | null }} repository
 */
export function parsedModule(file, text, { exists, moduleOf }) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  const self = `/${file}`;
  const folder = path.posix.dirname(self);
  const { constants, imported, mentions } = collect(source);

  const resolveModule = (absolute) => {
    const target = absolute.slice(1);
    return [...EXTENSIONS.map((extension) => target + extension), target.replace(/\.js$/, '.ts'), target.replace(/\.js$/, '.tsx')].find(exists);
  };
  const specifierPath = (specifier, from = folder) => {
    if (specifier.startsWith('.')) return path.posix.resolve(from, specifier);
    return specifier.startsWith('@/') ? `/src/${specifier.slice(2)}` : null;
  };

  /** The file a name of this module is imported from, unless that is a package. */
  function importedFrom(name) {
    const target = imported.has(name) && specifierPath(imported.get(name).specifier);
    return target ? resolveModule(target) : undefined;
  }

  const evaluating = new Set();
  const results = new Map();
  /** What this expression stands for: { absolute } for a path, { text } for any other text, null when nothing is known. */
  function evaluate(node) {
    if (!node) return null;
    if (results.has(node)) return results.get(node);
    const result = workOut(node);
    if (!evaluating.size) results.set(node, result);
    return result;
  }
  function workOut(node) {
    if (ts.isStringLiteralLike(node)) return words(node.text);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node)) return evaluate(node.expression);
    if (ts.isTemplateExpression(node)) return evaluateTemplate(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return evaluateSum(node);
    if (ts.isIdentifier(node)) return evaluateName(node.text);
    if (ts.isPropertyAccessExpression(node)) {
      if (isImportMeta(node.expression)) return node.name.text === 'dirname' ? at(folder) : at(self);
      return SAME_PATH_PROPERTIES.has(node.name.text) ? evaluate(node.expression) : null;
    }
    if (ts.isNewExpression(node)) return calledName(node) === 'URL' ? evaluateUrl(node.arguments ?? []) : null;
    return ts.isCallExpression(node) ? evaluateCall(node) : null;
  }
  function evaluateName(name) {
    if (name === '__filename') return at(self);
    if (name === '__dirname') return at(folder);
    if (evaluating.has(name)) return null;
    evaluating.add(name);
    try {
      if (constants.has(name)) return evaluate(constants.get(name));
      const home = importedFrom(name);
      return home && !home.startsWith('src/') ? moduleOf(home)?.constant(imported.get(name).name) ?? null : null;
    } finally {
      evaluating.delete(name);
    }
  }
  function evaluateSum(node) {
    const left = evaluate(node.left);
    const right = evaluate(node.right);
    return left || right ? glue(left, right) : null;
  }
  function evaluateTemplate(node) {
    let value = words(node.head.text);
    for (const span of node.templateSpans) {
      const inserted = evaluate(span.expression);
      value = inserted?.absolute !== undefined && value.text === '' ? inserted : glue(value, inserted);
      value = glue(value, words(span.literal.text));
    }
    return value;
  }
  function evaluateUrl([target, base]) {
    const relative = evaluate(target);
    const from = evaluate(base);
    if (relative?.absolute !== undefined) return relative;
    if (relative?.text === undefined || from?.absolute === undefined) return null;
    const baseText = base && ts.isIdentifier(base) ? constants.get(base.text) : base;
    return at(path.posix.resolve(endsInSlash(baseText) ? from.absolute : path.posix.dirname(from.absolute), relative.text));
  }
  /** `new URL('../', import.meta.url)` is a folder, so an address relative to it starts inside it. */
  function endsInSlash(node) {
    if (!node || !ts.isNewExpression(node)) return false;
    return /(?:^|\/)\.{0,2}$/.test(evaluate(node.arguments?.[0])?.text ?? 'x');
  }
  function evaluateCall(node) {
    const name = calledName(node);
    const callee = node.expression;
    if (name === 'cwd') return at('/');
    if (name === 'join' || name === 'resolve') {
      if (ts.isPropertyAccessExpression(callee) && (isImportMeta(callee.expression) || requireFolder(callee.expression))) {
        const specifier = evaluate(node.arguments[0]);
        const target = specifier?.text === undefined ? null : specifierPath(specifier.text, requireFolder(callee.expression) ?? folder);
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

  /** The folder a `require` function loads from, or null when this is not one: `require`, or whatever createRequire() returned. */
  function requireFolder(node) {
    const made = isCreateRequire(node) ? node : ts.isIdentifier(node) ? constants.get(node.text) : undefined;
    if (isCreateRequire(made)) {
      const base = evaluate(made.arguments[0]);
      return base?.absolute === undefined ? null : path.posix.dirname(base.absolute);
    }
    return ts.isIdentifier(node) && node.text === 'require' ? folder : null;
  }
  /** The file this import, export or require loads: null when it is not one, undefined when it loads a package. */
  function importedFile(node) {
    let specifier;
    let from = folder;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier;
    else if (ts.isExternalModuleReference(node)) specifier = node.expression;
    else if (ts.isCallExpression(node)) {
      if (node.expression.kind !== ts.SyntaxKind.ImportKeyword) from = requireFolder(node.expression);
      if (from) specifier = node.arguments[0];
    }
    if (!specifier || !ts.isStringLiteralLike(specifier)) return null;
    const target = specifierPath(specifier.text, from);
    return target ? resolveModule(target) : undefined;
  }

  return { source, self, folder, evaluate, importedFile, importedFrom, mentions, constant: (name) => (constants.has(name) ? evaluateName(name) : null) };
}
