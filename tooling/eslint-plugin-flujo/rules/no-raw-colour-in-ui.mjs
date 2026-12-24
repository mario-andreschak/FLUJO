import { literalValues, propertyName } from '../styleText.mjs';

const COLOUR_NAMES = /^(?:color|htmlColor|bgcolor|background|backgroundColor|backgroundImage|(?:border|outline)(?:Top|Right|Bottom|Left|Block|Inline)?(?:Start|End)?(?:Color)?|textDecoration(?:Color)?|caretColor|accentColor|fill|stroke|stopColor|textShadow)$/;
const RAW_COLOUR = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\(|gradient\(|(?:^|[\s,(])(?:black|white|red|green|blue|gray|grey|yellow|orange|purple|pink|brown)(?=$|[\s,)])/i;
const FREE_FONT_SIZES = new Set(['inherit', 'small', 'medium', 'large']);

const rawColour = (value) => typeof value === 'string' && RAW_COLOUR.test(value);
const rawShadow = (value) => typeof value === 'string' && value.trim() !== '' && !['none', 'inherit'].includes(value) && !value.startsWith('var(--');
const rawFontSize = (value) => typeof value === 'number' || (typeof value === 'string' && !FREE_FONT_SIZES.has(value) && !value.startsWith('var(--'));

export default {
  meta: {
    type: 'problem',
    docs: { description: 'UI colours, gradients, shadows, and font sizes come from the theme' },
    schema: [],
    messages: {
      rawColour: 'Use a theme colour token instead of a raw colour or gradient in UI code.',
      rawShadow: 'Use a theme shadow token instead of a raw shadow in UI code.',
      rawFontSize: 'Use a theme typography value instead of a raw font size in UI code.',
    },
  },
  create(context) {
    const check = (node, name, value) => {
      if (COLOUR_NAMES.test(name) && literalValues(value).some(rawColour)) context.report({ node, messageId: 'rawColour' });
      if (name === 'boxShadow' && literalValues(value).some(rawShadow)) context.report({ node, messageId: 'rawShadow' });
      if (name === 'fontSize' && literalValues(value).some(rawFontSize)) context.report({ node, messageId: 'rawFontSize' });
    };
    return {
      Property(node) {
        check(node, propertyName(node), node.value);
      },
      JSXAttribute(node) {
        check(node, String(node.name?.name), node.value);
      },
    };
  },
};
