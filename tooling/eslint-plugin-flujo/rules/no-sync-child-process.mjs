const CHILD_PROCESS_MODULES = new Set(['child_process', 'node:child_process']);
const BLOCKING = new Set(['execSync', 'execFileSync', 'spawnSync']);
const isChildProcess = (source) => source?.type === 'Literal' && CHILD_PROCESS_MODULES.has(source.value);
const nameOf = (node, computed = false) => (node.type === 'Literal' ? node.value : node.type === 'Identifier' && !computed ? node.name : undefined);

/** `require('child_process')` and `await import('child_process')`. */
const loadsChildProcess = (node) => {
  if (node?.type === 'AwaitExpression') return loadsChildProcess(node.argument);
  if (node?.type === 'ImportExpression') return isChildProcess(node.source);
  return node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require' && isChildProcess(node.arguments[0]);
};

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
    const report = (node, name) => {
      if (BLOCKING.has(name)) context.report({ node, messageId: 'syncChildProcess', data: { name } });
    };
    return {
      ImportDeclaration(node) {
        if (!isChildProcess(node.source)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier') report(specifier, nameOf(specifier.imported));
          else namespaces.add(specifier.local.name);
        }
      },
      VariableDeclarator(node) {
        const fromModule = loadsChildProcess(node.init) || (node.init?.type === 'Identifier' && namespaces.has(node.init.name));
        if (!fromModule) return;
        if (node.id.type === 'Identifier') namespaces.add(node.id.name);
        else if (node.id.type === 'ObjectPattern') {
          for (const property of node.id.properties) if (property.type === 'Property') report(property, nameOf(property.key, property.computed));
        }
      },
      MemberExpression(node) {
        const { object } = node;
        if ((object.type === 'Identifier' && namespaces.has(object.name)) || loadsChildProcess(object)) report(node, nameOf(node.property, node.computed));
      },
    };
  },
};
