const propertyName = (node) => {
  if (node?.key?.type === 'Identifier') return node.key.name;
  if (node?.key?.type === 'Literal') return String(node.key.value);
  return '';
};

const literalText = (node) => node?.type === 'Literal' && typeof node.value === 'string'
  ? node.value
  : '';

const durationMs = (text) => {
  const values = [];
  for (const match of text.matchAll(/(?:^|\s|,)(\d*\.?\d+)\s*(ms|s)\b/gi)) {
    const value = Number(match[1]);
    values.push(match[2].toLowerCase() === 's' ? value * 1000 : value);
  }
  return values;
};

export default {
  meta: {
    type: 'problem',
    docs: { description: 'UI code does not blur content or add motion longer than 200 ms' },
    schema: [],
    messages: {
      blur: 'Remove blur from this UI. Use a solid theme surface.',
      slow: 'Keep UI motion at 200 ms or less, or remove it when it does not explain a state change.',
    },
  },
  create(context) {
    return {
      Property(node) {
        const name = propertyName(node);
        const text = literalText(node.value);
        if (name === 'backdropFilter') context.report({ node: node.key, messageId: 'blur' });
        if (/blur\s*\(/i.test(text)) context.report({ node: node.value, messageId: 'blur' });
        if (
          ['transition', 'transitionDuration', 'animation', 'animationDuration'].includes(name)
          && durationMs(text).some((duration) => duration > 200)
        ) {
          context.report({ node, messageId: 'slow' });
        }
      },
    };
  },
};
