const SHELL_FILE = /[\\/]src[\\/]frontend[\\/]components[\\/]ui[\\/](?:Question|Sheet|Picture)\.tsx$/;
const SHELL_COMPONENTS = new Set(['Dialog', 'Drawer', 'Modal', 'SwipeableDrawer']);

const importedName = (specifier) => specifier.imported?.name ?? specifier.imported?.value;

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Questions, windows and pictures in full size use the shared shells Question, Sheet and Picture' },
    schema: [],
    messages: {
      useShell: 'Use Question for a question, Sheet for a window over the page or Picture for a picture in full size so focus, sizing, and close behavior stay consistent.',
    },
  },
  create(context) {
    if (SHELL_FILE.test(context.filename)) return {};
    return {
      ImportDeclaration(node) {
        const source = String(node.source?.value ?? '');
        if (source === '@mui/material') {
          for (const specifier of node.specifiers) {
            if (specifier.type === 'ImportSpecifier' && SHELL_COMPONENTS.has(importedName(specifier))) {
              context.report({ node: specifier, messageId: 'useShell' });
            }
          }
          return;
        }
        const match = /^@mui\/material\/(Dialog|Drawer|Modal|SwipeableDrawer)$/.exec(source);
        if (match) context.report({ node, messageId: 'useShell' });
      },
      JSXOpeningElement(node) {
        if (node.name?.type === 'JSXIdentifier' && node.name.name === 'dialog') {
          context.report({ node, messageId: 'useShell' });
        }
      },
    };
  },
};
