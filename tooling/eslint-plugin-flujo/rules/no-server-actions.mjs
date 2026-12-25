const MESSAGE = 'Leave out "use server": code in src/backend runs on the server anyway. What a page needs from it goes '
  + 'through a route in src/app/api, where every request is checked.';

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Let pages reach the server only through API routes, never through server actions' },
    schema: [],
    messages: { serverAction: MESSAGE },
  },
  create(context) {
    return {
      'ExpressionStatement[directive="use server"]'(node) {
        context.report({ node, messageId: 'serverAction' });
      },
    };
  },
};
