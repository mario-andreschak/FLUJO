const WRITES = new Set(['pushState', 'replaceState']);
const isHistory = ({ type, name, property }) =>
  (type === 'Identifier' ? name : type === 'MemberExpression' ? property.name : undefined) === 'history';

const addressThroughHelper = {
  meta: {
    type: 'problem',
    docs: { description: 'A page changes its address with writeAddress, so it follows with the click' },
    schema: [],
    messages: {
      direct: 'Next tells a page about this address up to seconds later, and until then clicks and letters go to what was open before. Write it with writeAddress and read it with useSearchOf (or use usePageAddress for both).',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee, arguments: [, , address] } = node;
        if (address && callee.type === 'MemberExpression' && WRITES.has(callee.property.name) && isHistory(callee.object)) {
          context.report({ node, messageId: 'direct' });
        }
      },
    };
  },
};

export default addressThroughHelper;
