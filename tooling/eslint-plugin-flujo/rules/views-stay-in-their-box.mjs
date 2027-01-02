const RUNNING_PAGE = /(?:^|\/)(?:McpAppFrame|lazyAppFrame)$/;
const MOVES = new Set(['append', 'appendChild', 'insertBefore', 'prepend', 'replaceChildren', 'replaceWith', 'moveBefore']);

const viewsStayInTheirBox = {
  meta: {
    type: 'problem',
    docs: { description: 'The view of an app is drawn once, in LivingViews, and only boxes.ts moves it in the document' },
    schema: [],
    messages: {
      drawnTwice: 'LivingViews draws the running page of every view once, so that it goes on wherever it stands. Open one with openView and show it with StandingView or ViewPlace (docs/architecture/app-views.md).',
      moved: 'An app starts anew when the element around it is moved. Put a view somewhere else with moveView, and show another order or size with CSS (docs/architecture/app-views.md).',
    },
  },
  create(context) {
    const checkSource = (node, source) => {
      if (typeof source?.value === 'string' && RUNNING_PAGE.test(source.value)) context.report({ node, messageId: 'drawnTwice' });
    };
    return {
      ImportDeclaration(node) {
        const isOnlyTypes = node.importKind === 'type' || node.specifiers.length > 0 && node.specifiers.every(({ importKind }) => importKind === 'type');
        if (!isOnlyTypes) checkSource(node, node.source);
      },
      ImportExpression: node => checkSource(node, node.source),
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || callee.computed) return;
        const isInViews = /[\\/]appViews[\\/]/.test(context.filename);
        if (callee.property.name === 'moveBefore' || isInViews && MOVES.has(callee.property.name)) context.report({ node, messageId: 'moved' });
      },
    };
  },
};

export default viewsStayInTheirBox;
