const FLOATING_SHELL = /[\\/]src[\\/]frontend[\\/]components[\\/]ui[\\/](?:Question|Sheet|UndoToast)\.tsx$/;

const propertyName = (node) => {
  if (node?.key?.type === 'Identifier') return node.key.name;
  if (node?.key?.type === 'Literal') return String(node.key.value);
  return '';
};

const jsxName = (node) => {
  if (node?.name?.type === 'JSXIdentifier') return node.name.name;
  if (node?.name?.type === 'JSXMemberExpression') return node.name.property.name;
  return '';
};

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Viewport-fixed controls use the shared sheet, question, or undo shells' },
    schema: [],
    messages: {
      floating: 'Do not float controls over page content. Put the action in the page or use Sheet, Question, or UndoToast.',
    },
  },
  create(context) {
    if (FLOATING_SHELL.test(context.filename)) return {};
    return {
      Property(node) {
        if (
          propertyName(node) === 'position'
          && node.value?.type === 'Literal'
          && node.value.value === 'fixed'
        ) {
          context.report({ node, messageId: 'floating' });
        }
      },
      JSXOpeningElement(node) {
        if (['Fab', 'SpeedDial'].includes(jsxName(node))) {
          context.report({ node, messageId: 'floating' });
        }
      },
    };
  },
};
