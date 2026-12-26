const isOldName = (side) => side.type === 'BinaryExpression' && side.right.value === 'handoff';

function isPrefix(side) {
  const call = side.type === 'UnaryExpression' ? side.argument : side;
  return call.type === 'CallExpression' && call.callee.property?.name === 'startsWith';
}

const handoffNameThroughHelper = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow own checks for the tools that pass the work on; use isHandoffToolName' },
    schema: [],
    messages: {
      ownCheck: 'Passing the work on to the next step is no real tool, and a check of its own forgets one of its names. Use isHandoffToolName(name) from src/shared/utils/handoffNaming.ts.',
    },
  },
  create(context) {
    return {
      LogicalExpression(node) {
        const { left, right } = node;
        if ((isOldName(left) && isPrefix(right)) || (isPrefix(left) && isOldName(right))) context.report({ node, messageId: 'ownCheck' });
      },
    };
  },
};

export default handoffNameThroughHelper;
