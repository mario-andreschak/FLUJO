const isKey = node => node?.type === 'MemberExpression' && node.property.name === 'key';
const isLetter = node => node?.type === 'Literal' && /^[a-z]$/i.test(node.value);

const letterKeysThroughHelper = {
  meta: {
    type: 'problem',
    docs: { description: 'A key with a letter is read with isShortcut, so it works on every keyboard' },
    schema: [],
    messages: {
      direct: 'On a Russian or Greek keyboard this key has another letter, so nothing happens there. Ask isShortcut(event, letter) from @/frontend/utils/keyboard.',
    },
  },
  create(context) {
    const report = node => context.report({ node, messageId: 'direct' });
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === 'MemberExpression' && callee.property.name === 'toLowerCase' && isKey(callee.object)) report(node);
      },
      BinaryExpression(node) {
        if ((isKey(node.left) && isLetter(node.right)) || (isLetter(node.left) && isKey(node.right))) report(node);
      },
    };
  },
};

export default letterKeysThroughHelper;
