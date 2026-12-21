const keyName = (property) => {
  if (property.key?.type === 'Identifier') return property.key.name;
  if (property.key?.type === 'Literal') return String(property.key.value);
  return null;
};

const isOne = (node) => node?.type === 'Literal' && node.value === 1;

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Hidden screen-reader text uses visuallyHidden from @mui/utils' },
    schema: [],
    messages: {
      hiddenText:
        'In MUI `sx`, `{{name}}: 1` means 100%, so this hidden text is as wide as its parent and pushes the page '
        + 'sideways. Use `sx={visuallyHidden}` from `@mui/utils`.',
    },
  },
  create(context) {
    return {
      ObjectExpression(node) {
        const properties = node.properties.filter((property) => property.type === 'Property');
        if (!properties.some((property) => ['clip', 'clipPath'].includes(keyName(property)))) return;
        for (const property of properties) {
          const name = keyName(property);
          if ((name === 'width' || name === 'height') && isOne(property.value)) {
            context.report({ node: property, messageId: 'hiddenText', data: { name } });
          }
        }
      },
    };
  },
};
