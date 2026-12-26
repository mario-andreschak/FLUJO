// On Windows `mkdtemp` is the one file call that fails with paths over about 248 characters.
// With a long data folder FLUJO never opened, and nobody could see why.
const keyName = (node) => (node.type === 'Identifier' ? node.name : node.type === 'Literal' ? node.value : undefined);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Create folders with a random name only through src/utils/newFolder.ts' },
    schema: [],
    messages: {
      direct: "Use `newFolder(prefix)` from '@/utils/newFolder'. `mkdtemp` fails on Windows when the path is longer than about 248 characters, and `newFolder` gives it the long form.",
    },
  },
  create(context) {
    const check = (node, name) => { if (name === 'mkdtemp') context.report({ node, messageId: 'direct' }); };
    return {
      ImportSpecifier: (node) => check(node, keyName(node.imported)),
      'ObjectPattern > Property': (node) => { if (!node.computed) check(node, keyName(node.key)); },
      MemberExpression: (node) => { if (!node.computed || node.property.type === 'Literal') check(node, keyName(node.property)); },
    };
  },
};
