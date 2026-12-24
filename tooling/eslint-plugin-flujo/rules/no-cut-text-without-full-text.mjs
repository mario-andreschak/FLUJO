import { literalValues, propertyName } from '../styleText.mjs';

const CUT_TEXT_FILE = /[\\/]src[\\/]frontend[\\/]components[\\/]ui[\\/]CutText\.tsx$/;

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Text that is visually shortened must expose its full value through CutText' },
    schema: [],
    messages: {
      useCutText: 'Use CutText for a shortened name so the full value is available on hover, focus, and touch. Let sentences, states and errors wrap.',
    },
  },
  create(context) {
    if (CUT_TEXT_FILE.test(context.filename)) return {};
    return {
      JSXAttribute(node) {
        if (node.name?.name === 'noWrap' && node.value?.expression?.value !== false) context.report({ node, messageId: 'useCutText' });
      },
      Property(node) {
        const name = propertyName(node);
        if (/^(?:Webkit)?lineClamp$/i.test(name) || (name === 'textOverflow' && literalValues(node.value).includes('ellipsis'))) {
          context.report({ node, messageId: 'useCutText' });
        }
      },
    };
  },
};
