const COLOR_KEYS = new Set([
  'color',
  'background',
  'backgroundColor',
  'borderColor',
  'outlineColor',
  'textDecorationColor',
  'fill',
  'stroke',
]);

const THEME_COLOUR = /^(?:primary|secondary|error|warning|info|success|text|background|grey|common|action)\.[A-Za-z0-9]+$|^divider$/;
const RAW_COLOUR = /^(?:#|rgba?\(|hsla?\(|oklch\(|lab\(|lch\(|color\()|^(?:black|white|red|green|blue|gray|grey|yellow|orange|purple|pink|brown)$/i;

const propertyName = (node) => {
  if (node?.key?.type === 'Identifier') return node.key.name;
  if (node?.key?.type === 'Literal') return String(node.key.value);
  return '';
};

const literalValues = (node) => {
  if (!node) return [];
  if (node.type === 'Literal') return [node.value];
  if (node.type === 'TemplateLiteral') return node.expressions.length === 0
    ? [node.quasis.map((quasi) => quasi.value.cooked ?? '').join('')]
    : [];
  if (node.type === 'ObjectExpression') {
    return node.properties.flatMap((property) => property.type === 'Property' ? literalValues(property.value) : []);
  }
  if (node.type === 'ArrayExpression') return node.elements.flatMap(literalValues);
  if (node.type === 'ConditionalExpression') return [...literalValues(node.consequent), ...literalValues(node.alternate)];
  return [];
};

const rawColour = (value) => typeof value === 'string'
  && !['transparent', 'inherit', 'currentColor', 'none'].includes(value)
  && !value.startsWith('var(--')
  && !THEME_COLOUR.test(value)
  && RAW_COLOUR.test(value);

const rawShadow = (value) => typeof value === 'string'
  && value !== 'none'
  && value !== 'inherit'
  && !value.startsWith('var(--');

const rawFontSize = (value) => (typeof value === 'number')
  || (typeof value === 'string' && !['inherit', 'medium', 'small', 'large'].includes(value));

const attributeName = (node) => node.name?.name;
const attributeValue = (node) => node.value?.type === 'Literal' ? node.value.value : undefined;

export default {
  meta: {
    type: 'problem',
    docs: { description: 'UI colours, shadows, and font sizes come from the theme' },
    schema: [],
    messages: {
      rawColour: 'Use a theme colour token instead of a raw colour in UI code.',
      rawShadow: 'Use a theme shadow token instead of a raw shadow in UI code.',
      rawFontSize: 'Use a theme typography value instead of a raw font size in UI code.',
    },
  },
  create(context) {
    return {
      Property(node) {
        const name = propertyName(node);
        const values = literalValues(node.value);
        if (COLOR_KEYS.has(name) && values.some(rawColour)) {
          context.report({ node, messageId: 'rawColour' });
        }
        if (name === 'boxShadow' && values.some(rawShadow)) {
          context.report({ node, messageId: 'rawShadow' });
        }
        if (name === 'fontSize' && values.some(rawFontSize)) {
          context.report({ node, messageId: 'rawFontSize' });
        }
      },
      JSXAttribute(node) {
        const name = attributeName(node);
        const value = attributeValue(node);
        if (COLOR_KEYS.has(name) && rawColour(value)) context.report({ node, messageId: 'rawColour' });
        if (name === 'boxShadow' && rawShadow(value)) context.report({ node, messageId: 'rawShadow' });
        if (name === 'fontSize' && rawFontSize(value)) context.report({ node, messageId: 'rawFontSize' });
      },
    };
  },
};
