// The fleet listener built the address of its call to FLUJO as new URL(path, origin)
// with a path from the request (code scanning alert #503). Resolving a path against
// an origin lets `//host/x`, `/\host` or `http://host/x` replace the host, port and
// protocol, so the call's safety rested on a check somewhere else. Fleet code builds
// such addresses with urlOn(origin, path), which sets the path as a path; a path is
// only resolved against an `.invalid` base, which no call can ever reach.
const MESSAGE = 'new URL(path, base) lets a path such as //host/x or http://host/x replace the base\'s host. To call '
  + 'an address, build it with urlOn(origin, path) from \'@/backend/services/fleet/targetUrl\'; to read a path, '
  + 'resolve it against a fixed base on a .invalid host, such as \'http://fleet.invalid\'.';

function literalString(node, scope) {
  if (node?.type === 'TSAsExpression' || node?.type === 'TSNonNullExpression') return literalString(node.expression, scope);
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  if (node?.type !== 'Identifier') return null;
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(node.name);
    if (!variable) continue;
    const [definition] = variable.defs;
    const declaration = definition?.parent;
    if (definition?.type !== 'Variable' || declaration?.kind !== 'const') return null;
    return literalString(definition.node.init, current);
  }
  return null;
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
    docs: { description: 'Fleet code never resolves a path against a real origin; it builds call addresses with urlOn()' },
    schema: [],
    messages: { resolvedAgainstOrigin: MESSAGE },
  },
  create(context) {
    return {
      'NewExpression[callee.name="URL"]'(node) {
        if (node.arguments.length < 2) return;
        const scope = context.sourceCode.getScope(node);
        if (literalString(node.arguments[0], scope) !== null) return;
        const base = literalString(node.arguments[1], scope);
        if (base !== null && neverReached(base)) return;
        context.report({ node, messageId: 'resolvedAgainstOrigin' });
      },
    };
  },
};
