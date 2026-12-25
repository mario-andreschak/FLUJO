// Node calls the memory a Mac hands back at once taken. Runs waited until their
// deadline for 320 MB on a Mac that had 4 GB to spare (#1984).
const DIRECT = new Set(['freemem', 'availableMemory']);
const nameOf = (node) => (node.type === 'Identifier' ? node.name : node.value);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Ask for free memory only through src/utils/freeMemory.ts' },
    schema: [],
    messages: {
      direct:
        "Use `freeMemoryBytes()` or `measuredFreeMemoryBytes()` from '@/utils/freeMemory'. On a Mac Node counts memory "
        + 'that is handed back at once as taken, so its own number is far too small there.',
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if ((!node.computed || node.property.type === 'Literal') && DIRECT.has(nameOf(node.property))) {
          context.report({ node, messageId: 'direct' });
        }
      },
      ImportSpecifier(node) {
        if (DIRECT.has(nameOf(node.imported))) context.report({ node, messageId: 'direct' });
      },
      'ObjectPattern > Property'(node) {
        if (!node.computed && DIRECT.has(nameOf(node.key))) context.report({ node, messageId: 'direct' });
      },
    };
  },
};
