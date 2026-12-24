const CHILD_PROCESS_MODULES = new Set(['child_process', 'node:child_process']);
const BLOCKING_CALLS = new Set(['execSync', 'execFileSync', 'spawnSync']);
const propertyName = (node) => (node.type === 'Identifier' ? node.name : node.type === 'Literal' ? node.value : undefined);
const isChildProcessRequire = (node) => node?.type === 'CallExpression'
  && node.callee.type === 'Identifier'
  && node.callee.name === 'require'
  && node.arguments[0]?.type === 'Literal'
  && CHILD_PROCESS_MODULES.has(node.arguments[0].value);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow synchronous child processes in server code' },
    schema: [],
    messages: {
      syncChildProcess:
        '`{{name}}` blocks the event loop, which stalls every chat, flow and request in FLUJO while the process runs. '
        + 'Use spawn, exec or execFile and await the child without blocking the server.',
    },
  },
  create(context) {
    const namespaces = new Set();
    const blockingBindings = new Map();

    const addPattern = (pattern) => {
      if (pattern.type === 'Identifier') namespaces.add(pattern.name);
      if (pattern.type !== 'ObjectPattern') return;
      for (const property of pattern.properties) {
        if (property.type !== 'Property' || property.computed) continue;
        const key = propertyName(property.key);
        const local = property.value.type === 'AssignmentPattern' ? property.value.left : property.value;
        if (BLOCKING_CALLS.has(key) && local.type === 'Identifier') blockingBindings.set(local.name, key);
      }
    };

    return {
      ImportDeclaration(node) {
        if (!CHILD_PROCESS_MODULES.has(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier') {
            const imported = propertyName(specifier.imported);
            if (BLOCKING_CALLS.has(imported)) blockingBindings.set(specifier.local.name, imported);
          } else {
            namespaces.add(specifier.local.name);
          }
        }
      },
      VariableDeclarator(node) {
        if (isChildProcessRequire(node.init)) addPattern(node.id);
      },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === 'Identifier' && blockingBindings.has(callee.name)) {
          const name = blockingBindings.get(callee.name);
          context.report({ node, messageId: 'syncChildProcess', data: { name } });
          return;
        }
        if (callee.type !== 'MemberExpression') return;
        const name = callee.computed ? propertyName(callee.property) : callee.property.name;
        if (!BLOCKING_CALLS.has(name)) return;
        const fromNamespace = callee.object.type === 'Identifier' && namespaces.has(callee.object.name);
        if (fromNamespace || isChildProcessRequire(callee.object)) {
          context.report({ node, messageId: 'syncChildProcess', data: { name } });
        }
      },
    };
  },
};
