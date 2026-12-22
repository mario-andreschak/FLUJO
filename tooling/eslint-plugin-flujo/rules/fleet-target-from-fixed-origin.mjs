// The fleet listener built the address of its call to FLUJO as new URL(path, origin)
// with a path from the request (code scanning alert #503). Resolving a path against
// an origin lets `//host/x`, `/\host` or `http://host/x` replace the host, port and
// protocol, so the call's safety rested on a check somewhere else. Pasting an address
// and a path together as text (`${origin}${path}`, origin + path) has the same flaw:
// a path such as `@host/x` or `.host/x` changes where the call goes. Fleet code builds
// such addresses with urlOn(origin, path), which sets the path as a path; a path is
// only resolved against an `.invalid` base, which no call can ever reach.
const RESOLVED = 'new URL(path, base) lets a path such as //host/x or http://host/x replace the base\'s host. To call '
  + 'an address, build it with urlOn(origin, path) from \'@/backend/services/fleet/targetUrl\'; to read a path, '
  + 'resolve it against a fixed base on a .invalid host, such as \'http://fleet.invalid\'.';
const PASTED = 'An address pasted together with a path as text goes elsewhere when the path does not start with "/" '
  + '(@host/x or .host/x change the host). Build the address with urlOn(origin, path) from '
  + '\'@/backend/services/fleet/targetUrl\', or write a fixed "/" right after the address.';

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const CALLERS = new Set(['request', 'get']);
const NODE_HTTP = new Set(['http', 'https']);

function unwrap(node) {
  return node?.type === 'TSAsExpression' || node?.type === 'TSNonNullExpression' ? unwrap(node.expression) : node;
}

function constInit(node, scope) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(node.name);
    if (!variable) continue;
    const [definition] = variable.defs;
    if (definition?.type !== 'Variable' || definition.parent?.kind !== 'const') return null;
    return { init: definition.node.init, scope: current };
  }
  return null;
}

function literalString(node, scope) {
  const bare = unwrap(node);
  if (bare?.type === 'Literal' && typeof bare.value === 'string') return bare.value;
  if (bare?.type === 'TemplateLiteral' && bare.expressions.length === 0) return bare.quasis[0].value.cooked;
  if (bare?.type !== 'Identifier') return null;
  const found = constInit(bare, scope);
  return found ? literalString(found.init, found.scope) : null;
}

/** The pieces of a text, in order: fixed text, or a value only known when the code runs. */
function pieces(node, scope, depth = 0) {
  const bare = unwrap(node);
  const fixed = literalString(bare, scope);
  if (fixed !== null) return [{ text: fixed }];
  if (depth < 4 && bare?.type === 'TemplateLiteral') {
    return bare.quasis.flatMap((quasi, index) => [
      { text: quasi.value.cooked ?? '' },
      ...(index < bare.expressions.length ? pieces(bare.expressions[index], scope, depth + 1) : []),
    ]);
  }
  if (depth < 4 && bare?.type === 'BinaryExpression' && bare.operator === '+') {
    return [...pieces(bare.left, scope, depth + 1), ...pieces(bare.right, scope, depth + 1)];
  }
  if (depth < 4 && bare?.type === 'Identifier') {
    const found = constInit(bare, scope);
    if (found?.init) return pieces(found.init, found.scope, depth + 1);
  }
  return [{ value: true }];
}

/** Fixed text next to each other joined, empty text left out. */
function joined(list) {
  const out = [];
  for (const piece of list) {
    if (piece.text === '') continue;
    const last = out.at(-1);
    if (piece.text !== undefined && last?.text !== undefined) last.text += piece.text;
    else out.push({ ...piece });
  }
  return out;
}

/**
 * Whether a value in the address part of the text (before its path, query or fragment begins) is followed by another
 * value or by text that does not start the path, so the text after it can change the host, port or protocol.
 */
function pastesOntoAddress(node, scope) {
  const list = joined(pieces(node, scope));
  for (let index = 0; index < list.length; index += 1) {
    const piece = list[index];
    if (piece.text !== undefined) {
      if (/[/?#]/.test(piece.text.replace(SCHEME, ''))) return false;
      continue;
    }
    const next = list[index + 1];
    if (!next) return false;
    if (next.value) return true;
    if (/^[/?#]/.test(next.text)) return false;
    if (!next.text.startsWith(':')) return true;
  }
  return false;
}

function callsAnAddress(callee) {
  if (callee.type === 'Identifier') return /fetch/i.test(callee.name);
  if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier') return false;
  if (/fetch/i.test(callee.property.name)) return true;
  return callee.object.type === 'Identifier' && NODE_HTTP.has(callee.object.name) && CALLERS.has(callee.property.name);
}

function neverReached(base) {
  try {
    return new URL(base).hostname.endsWith('.invalid');
  } catch {
    return false;
  }
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Fleet code never resolves or pastes a path onto a real origin; it builds call addresses with urlOn()' },
    schema: [],
    messages: { resolvedAgainstOrigin: RESOLVED, pastedOntoOrigin: PASTED },
  },
  create(context) {
    const pasted = (node, target) => {
      if (target && pastesOntoAddress(target, context.sourceCode.getScope(node))) context.report({ node: target, messageId: 'pastedOntoOrigin' });
    };
    return {
      NewExpression(node) {
        if (node.callee.type !== 'Identifier' || (node.callee.name !== 'URL' && node.callee.name !== 'Request')) return;
        const scope = context.sourceCode.getScope(node);
        if (node.callee.name === 'URL' && node.arguments.length >= 2 && literalString(node.arguments[0], scope) === null) {
          const base = literalString(node.arguments[1], scope);
          if (base === null || !neverReached(base)) {
            context.report({ node, messageId: 'resolvedAgainstOrigin' });
            return;
          }
        }
        pasted(node, node.arguments[0]);
      },
      CallExpression(node) {
        if (callsAnAddress(node.callee)) pasted(node, node.arguments[0]);
      },
    };
  },
};
