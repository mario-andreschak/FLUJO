// "Copy link" said "Link copied" and the phone still held the old text: at an address without https the browser has no
// clipboard for a page, and its old way to copy answers "done" also when it copied nothing.
const nameOf = (node) => {
  if (node?.type === 'ChainExpression') return nameOf(node.expression);
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'MemberExpression') return node.computed ? node.property.value : node.property.name;
  return undefined;
};

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Copy text only through src/frontend/utils/copyText.ts' },
    schema: [],
    messages: {
      direct:
        "Use `copyText` from '@/frontend/utils/copyText'. It also copies at an address without https, answers `true` only when "
        + 'the person has the text, and otherwise shows it ready to be copied by hand.',
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        const name = nameOf(node);
        if ((name === 'writeText' || name === 'write') && nameOf(node.object) === 'clipboard') context.report({ node, messageId: 'direct' });
      },
      CallExpression(node) {
        const command = node.arguments[0]?.value;
        if (nameOf(node.callee) === 'execCommand' && (command === 'copy' || command === 'cut')) context.report({ node, messageId: 'direct' });
      },
    };
  },
};
