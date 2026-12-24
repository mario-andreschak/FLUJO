import { literalValues, propertyName } from '../styleText.mjs';

const FLOATING_SHELL = /[\\/]src[\\/]frontend[\\/]components[\\/]ui[\\/]UndoToast\.tsx$/;
const FLOATING_COMPONENTS = new Set(['Fab', 'SpeedDial']);

const componentName = ({ name }) => (name?.type === 'JSXMemberExpression' ? name.property.name : name?.name);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Controls fixed to the window use the shared sheet, question, or undo shells' },
    schema: [],
    messages: {
      floating: 'Do not float controls over page content. Put the action in the page or use Sheet, Question, or UndoToast.',
    },
  },
  create(context) {
    if (FLOATING_SHELL.test(context.filename)) return {};
    const check = (node, name, value) => {
      if (name === 'position' && literalValues(value).includes('fixed')) context.report({ node, messageId: 'floating' });
    };
    return {
      Property(node) {
        check(node, propertyName(node), node.value);
      },
      JSXAttribute(node) {
        check(node, node.name?.name, node.value);
      },
      JSXOpeningElement(node) {
        if (FLOATING_COMPONENTS.has(componentName(node))) context.report({ node, messageId: 'floating' });
      },
    };
  },
};
