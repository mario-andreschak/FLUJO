// Which agent a chat works with was decided in about twenty places, and some forgot the chat's own copy.
const MESSAGE = 'Ask agentOfChat(chat) from \'@/backend/execution/flow/chatSetup/agentOfChat\' which agent a chat works with. '
  + 'It takes the chat\'s own copy, else the saved agent, and is the one place to change when that rule changes.';

const nameOf = (node) => {
  if (node?.type === 'ChainExpression') return nameOf(node.expression);
  if (node?.type === 'MemberExpression' && !node.computed) return node.property.name;
  return node?.type === 'Identifier' ? node.name : undefined;
};

function readsSavedAgent(node) {
  if (!node) return false;
  if (node.type === 'CallExpression') return nameOf(node.callee) === 'getFlow' || readsSavedAgent(node.callee);
  if (node.type === 'AwaitExpression') return readsSavedAgent(node.argument);
  if (node.type === 'MemberExpression') return readsSavedAgent(node.object);
  if (node.type === 'LogicalExpression') return readsSavedAgent(node.left) || readsSavedAgent(node.right);
  if (node.type === 'ConditionalExpression') return readsSavedAgent(node.consequent) || readsSavedAgent(node.alternate);
  return false;
}

const rule = {
  meta: { type: 'problem', schema: [], messages: { ownRule: MESSAGE } },
  create(context) {
    return {
      LogicalExpression(node) {
        if (node.operator !== '&&' && nameOf(node.left) === 'flowSnapshot' && readsSavedAgent(node.right)) {
          context.report({ node, messageId: 'ownRule' });
        }
      },
    };
  },
};

export default rule;
