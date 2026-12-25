const queueThroughHelper = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow queues made of a map of promises; use oneAfterTheOther' },
    schema: [],
    messages: {
      ownQueue: 'A queue made by hand easily keeps ended work in its map or stops after a failure. Use oneAfterTheOther(line, key, task) from src/utils/oneAfterTheOther.ts, which runs the task after everything before it under the same key.',
    },
  },
  create(context) {
    return {
      "LogicalExpression[operator='??'][left.callee.property.name='get'][right.callee.object.name='Promise'][right.callee.property.name='resolve']"(node) {
        context.report({ node, messageId: 'ownQueue' });
      },
    };
  },
};

export default queueThroughHelper;
