const rawDateMethods = new Set(['formatDate', 'toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']);

function memberName(node) {
  if (!node || node.type !== 'MemberExpression' || node.computed) return undefined;
  return node.property.type === 'Identifier' ? node.property.name : undefined;
}

function isIntlDateTimeFormat(node) {
  return node?.type === 'MemberExpression'
    && !node.computed
    && node.object.type === 'Identifier'
    && node.object.name === 'Intl'
    && node.property.type === 'Identifier'
    && node.property.name === 'DateTimeFormat';
}

const dateTimeThroughHelper = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep ordinary dates and times in the three shared forms.' },
    schema: [],
    messages: {
      standard: 'Use formatDay, formatDayAndTime, or formatNearTime, and formatNumber for a number. Raw date formatting is only for calendar labels.',
    },
  },
  create(context) {
    const checkCall = (node) => {
      if (node.callee.type === 'Identifier' && node.callee.name === 'formatDate') {
        context.report({ node, messageId: 'standard' });
      } else if (rawDateMethods.has(memberName(node.callee))) {
        context.report({ node, messageId: 'standard' });
      } else if (isIntlDateTimeFormat(node.callee)) {
        context.report({ node, messageId: 'standard' });
      }
    };
    return {
      CallExpression: checkCall,
      NewExpression(node) {
        if (isIntlDateTimeFormat(node.callee)) context.report({ node, messageId: 'standard' });
      },
    };
  },
};

export default dateTimeThroughHelper;
