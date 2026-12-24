const CUT_TEXT_FILE = /[\\/]src[\\/]frontend[\\/]components[\\/]ui[\\/]CutText\.tsx$/;

const propertyName = (node) => {
  if (node?.key?.type === 'Identifier') return node.key.name;
  if (node?.key?.type === 'Literal') return String(node.key.value);
  return '';
};

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Text that is visually shortened must expose its full value through CutText' },
    schema: [],
    messages: {
      useCutText: 'Use CutText for shortened text so the full value is available on hover, focus, and touch.',
    },
  },
  create(context) {
    if (CUT_TEXT_FILE.test(context.filename)) return {};
    return {
      JSXAttribute(node) {
        if (node.name?.name === 'noWrap') context.report({ node, messageId: 'useCutText' });
      },
      Property(node) {
        const name = propertyName(node);
        if (name === 'WebkitLineClamp' || name === 'lineClamp') {
          context.report({ node, messageId: 'useCutText' });
          return;
        }
        if (
          name === 'textOverflow'
          && node.value?.type === 'Literal'
          && String(node.value.value).toLowerCase() === 'ellipsis'
        ) {
          context.report({ node, messageId: 'useCutText' });
        }
      },
    };
  },
};
