// Webpack takes over `import { createRequire } from 'node:module'`. When the
// argument is not fixed text it only warns "module.createRequire failed parsing
// argument" and compiles the call to `undefined`, so the code works under Jest
// and `node` but fails in every built FLUJO (#1641: code mode's sandbox).
const NODE_MODULE = new Set(['module', 'node:module']);

const MESSAGE = 'Webpack replaces a named createRequire import with undefined when its argument is not fixed text, '
  + 'so this breaks only in the built app. Import the module whole and read the function at run time: '
  + '`import * as nodeModule from \'node:module\'` then '
  + '`const nativeCreateRequire: typeof nodeModule.createRequire = Reflect.get(nodeModule, \'createRequire\');` '
  + '(as in src/backend/services/mcp/shippedWorkspacePackages.ts).';

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Read createRequire with Reflect.get so webpack cannot replace it' },
    schema: [],
    messages: { namedCreateRequire: MESSAGE },
  },
  create(context) {
    return {
      ImportSpecifier(node) {
        const declaration = node.parent;
        if (declaration.importKind === 'type' || node.importKind === 'type') return;
        if (!NODE_MODULE.has(declaration.source.value)) return;
        const imported = node.imported.type === 'Identifier' ? node.imported.name : node.imported.value;
        if (imported === 'createRequire') context.report({ node, messageId: 'namedCreateRequire' });
      },
    };
  },
};
