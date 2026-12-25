const personReturnsThroughHelper = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow own focus listeners on the window; use onReturn' },
    schema: [],
    messages: {
      ownListener: 'A page that gets its own "focus" listener misses returns or reads twice, because the browser also says "visibilitychange". Use useOnReturn(callback) or onReturn(callback) from src/frontend/hooks/useOnReturn.ts, which call once each time the person comes back.',
    },
  },
  create(context) {
    return {
      "CallExpression[callee.object.name='window'][callee.property.name='addEventListener'][arguments.0.value='focus']"(node) {
        context.report({ node, messageId: 'ownListener' });
      },
    };
  },
};

export default personReturnsThroughHelper;
