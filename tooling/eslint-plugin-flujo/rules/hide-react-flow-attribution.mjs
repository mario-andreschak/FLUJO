function hidesAttribution(attribute) {
  if (attribute.type !== 'JSXAttribute' || attribute.name.name !== 'proOptions') return false;
  const options = attribute.value?.type === 'JSXExpressionContainer' ? attribute.value.expression : null;
  if (options?.type !== 'ObjectExpression') return false;
  return options.properties.some(property => (
    property.type === 'Property'
    && !property.computed
    && (property.key.name === 'hideAttribution' || property.key.value === 'hideAttribution')
    && property.value.type === 'Literal'
    && property.value.value === true
  ));
}

const hideReactFlowAttribution = {
  meta: {
    type: 'problem',
    docs: { description: 'Every product canvas hides React Flow attribution' },
    schema: [],
    messages: {
      hide: 'Product maps do not show library branding. Give ReactFlow proOptions with hideAttribution set to true.',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'ReactFlow') return;
        if (!node.attributes.some(hidesAttribution)) context.report({ node, messageId: 'hide' });
      },
    };
  },
};

export default hideReactFlowAttribution;
