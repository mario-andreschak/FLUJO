// `fs.promises.realpath` rewrites Windows short names and letter case, `fs.realpath`
// does not. Code that compared the first one's answer with the path it started from
// refused valid folders as links in seven places (#1970, item 12).
const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises', 'fs-extra', 'graceful-fs']);
const keyName = (node) => (node.type === 'Identifier' ? node.name : node.type === 'Literal' ? node.value : undefined);
const memberName = (node) => (node.computed && node.property.type !== 'Literal' ? undefined : keyName(node.property));

function loadsFs(node) {
  if (node?.type === 'AwaitExpression') return loadsFs(node.argument);
  if (node?.type === 'ImportExpression') return FS_MODULES.has(node.source.value);
  return node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require'
    && FS_MODULES.has(node.arguments[0]?.value);
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Resolve links only through src/utils/realpath.ts' },
    schema: [],
    messages: {
      direct:
        "Use a helper from '@/utils/realpath'. `realpath` keeps the spelling of the path, so its answer can be compared with "
        + 'the path you started from to find a link. `canonicalRealpath` expands Windows short names (`C:\\PROGRA~1`) and '
        + 'letter case, so compare its answer only with another path that went through it.',
    },
  },
  create(context) {
    const bindings = new Set();
    const isFs = (node) => loadsFs(node)
      || (node?.type === 'Identifier' && bindings.has(node.name))
      || (node?.type === 'MemberExpression' && memberName(node) === 'promises' && isFs(node.object));
    const visitPattern = (pattern) => {
      if (pattern.type === 'Identifier') bindings.add(pattern.name);
      if (pattern.type !== 'ObjectPattern') return;
      for (const property of pattern.properties) {
        if (property.type !== 'Property') continue;
        const name = keyName(property.key);
        if (name === 'realpath') context.report({ node: property, messageId: 'direct' });
        if (name === 'promises') visitPattern(property.value);
      }
    };
    return {
      ImportDeclaration(node) {
        if (!FS_MODULES.has(node.source.value)) return;
        for (const specifier of node.specifiers) {
          const imported = specifier.type === 'ImportSpecifier' ? keyName(specifier.imported) : 'default';
          if (imported === 'realpath') context.report({ node: specifier, messageId: 'direct' });
          if (imported === 'default' || imported === 'promises') bindings.add(specifier.local.name);
        }
      },
      VariableDeclarator(node) {
        if (isFs(node.init)) visitPattern(node.id);
      },
      MemberExpression(node) {
        if (memberName(node) === 'realpath' && isFs(node.object)) context.report({ node, messageId: 'direct' });
      },
    };
  },
};
