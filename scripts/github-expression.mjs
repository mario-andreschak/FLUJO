// Evaluates the part of GitHub's workflow expression language that concurrency settings use,
// so a check can play a workflow's groups through real events instead of matching their text.
// Anything outside that part is refused, never guessed.

const TOKEN = /\s*(?:(\|\||&&|==|!=|[!(),])|'((?:[^']|'')*)'|(-?\d+(?:\.\d+)?)|([A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*))/y;

function tokenize(source) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    if (/^\s*$/.test(source.slice(TOKEN.lastIndex))) break;
    const start = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) throw new Error(`The expression "${source}" uses syntax this check cannot read, at "${source.slice(start)}".`);
    if (match[1]) tokens.push({ op: match[1] });
    else if (match[2] !== undefined) tokens.push({ value: match[2].replaceAll("''", "'") });
    else if (match[3] !== undefined) tokens.push({ value: Number(match[3]) });
    else tokens.push({ name: match[4] });
  }
  return tokens;
}

const truthy = (value) => !(value === false || value === null || value === undefined || value === 0 || value === '' || Number.isNaN(value));
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
function toNumber(value) {
  if (value === null || value === undefined || value === '' || value === false) return 0;
  if (value === true) return 1;
  if (typeof value === 'number') return value;
  return typeof value === 'string' && JSON_NUMBER.test(value) ? Number(value) : NaN;
}
function text(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') throw new Error('A list or object cannot be used as text here; this check does not guess how GitHub writes it.');
  return String(value);
}

function equal(left, right) {
  if (typeof left === 'string' && typeof right === 'string') return left.toLowerCase() === right.toLowerCase();
  if (typeof left === typeof right) return left === right;
  return toNumber(left) === toNumber(right);
}

// format('{0} and {1}', a, b): {{ and }} stand for braces; any other brace, or a missing argument, is an error.
function format(source, ...args) {
  if (typeof source !== 'string') throw new Error('format needs text as its first argument.');
  return source.replace(/\{\{|\}\}|\{(\d+)\}|[{}]/g, (match, number) => {
    if (match === '{{') return '{';
    if (match === '}}') return '}';
    if (number === undefined) throw new Error(`format('${source}') has a brace that is not a placeholder.`);
    if (Number(number) >= args.length) throw new Error(`format('${source}') has no argument ${number}.`);
    return text(args[Number(number)]);
  });
}

// Each function with the number of arguments GitHub requires.
const FUNCTIONS = {
  startswith: { arity: [2, 2], run: (value, prefix) => text(value).toLowerCase().startsWith(text(prefix).toLowerCase()) },
  endswith: { arity: [2, 2], run: (value, suffix) => text(value).toLowerCase().endsWith(text(suffix).toLowerCase()) },
  contains: { arity: [2, 2], run: (value, part) => (Array.isArray(value) ? value.some((item) => equal(item, part)) : text(value).toLowerCase().includes(text(part).toLowerCase())) },
  format: { arity: [1, Infinity], run: format },
};

function evaluateExpression(source, context) {
  const tokens = tokenize(source);
  let index = 0;
  const peek = (op) => tokens[index]?.op === op;
  const expect = (op) => {
    if (!peek(op)) throw new Error(`The expression "${source}" is missing "${op}".`);
    index += 1;
  };
  // Names are read without regard to case, as GitHub does. A name the simulated run lacks is refused,
  // except inside github.event, whose fields differ from one event to the next.
  const lookup = (path) => {
    const keys = path.split('.');
    let value = context;
    keys.forEach((key, depth) => {
      const found = value !== null && typeof value === 'object' ? Object.keys(value).find((name) => name.toLowerCase() === key.toLowerCase()) : undefined;
      if (found !== undefined) value = value[found];
      else if (depth >= 2 && keys[0].toLowerCase() === 'github' && keys[1].toLowerCase() === 'event') value = null;
      else throw new Error(`The expression "${source}" reads ${path}, which this check cannot evaluate.`);
    });
    return value;
  };
  const primary = () => {
    const token = tokens[index++];
    if (!token) throw new Error(`The expression "${source}" ends too early.`);
    if (token.op === '(') {
      const value = or();
      expect(')');
      return value;
    }
    if (token.op === '!') return !truthy(primary());
    if ('value' in token) return token.value;
    if (token.name) {
      const word = token.name.toLowerCase();
      if (word === 'true') return true;
      if (word === 'false') return false;
      if (word === 'null') return null;
      if (peek('(')) {
        const fn = FUNCTIONS[word];
        if (!fn) throw new Error(`The expression "${source}" calls ${token.name}, which this check cannot evaluate.`);
        index += 1;
        const args = [];
        while (!peek(')')) {
          args.push(or());
          if (!peek(')')) expect(',');
        }
        expect(')');
        const [least, most] = fn.arity;
        if (args.length < least || args.length > most) {
          throw new Error(`The expression "${source}" calls ${token.name} with ${args.length} arguments instead of ${least === most ? least : `at least ${least}`}.`);
        }
        return fn.run(...args);
      }
      return lookup(token.name);
    }
    throw new Error(`The expression "${source}" has "${token.op}" where a value belongs.`);
  };
  const comparison = () => {
    let value = primary();
    while (peek('==') || peek('!=')) {
      const op = tokens[index++].op;
      const right = primary();
      value = op === '==' ? equal(value, right) : !equal(value, right);
    }
    return value;
  };
  const and = () => {
    let value = comparison();
    while (peek('&&')) {
      index += 1;
      const right = comparison();
      value = truthy(value) ? right : value;
    }
    return value;
  };
  const or = () => {
    let value = and();
    while (peek('||')) {
      index += 1;
      const right = and();
      value = truthy(value) ? value : right;
    }
    return value;
  };
  const result = or();
  if (index !== tokens.length) throw new Error(`The expression "${source}" has more after its end.`);
  return result;
}

/** A value that is exactly one `${{ }}` keeps its type; anything else becomes text, as GitHub does. */
export function evaluateWorkflowValue(value, context) {
  if (typeof value !== 'string') return value;
  const whole = /^\s*\$\{\{([\s\S]*?)\}\}\s*$/.exec(value);
  if (whole && !whole[1].includes('}}')) return evaluateExpression(whole[1], context);
  return value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, source) => text(evaluateExpression(source, context)));
}
