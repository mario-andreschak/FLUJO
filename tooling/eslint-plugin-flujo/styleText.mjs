export const propertyName = (node) => {
  if (node?.key?.type === 'Identifier' && !node.computed) return node.key.name;
  if (node?.key?.type === 'Literal') return String(node.key.value);
  return '';
};

/**
 * Every literal value an expression can produce or contain: both sides of a condition, the values of a responsive
 * object, the fixed parts of a template string, the arguments of a call and what a `(theme) => …` returns.
 */
export function literalValues(node) {
  switch (node?.type) {
    case 'Literal':
      return [node.value];
    case 'TemplateLiteral':
      return [...node.quasis.map((quasi) => quasi.value.cooked ?? ''), ...node.expressions.flatMap(literalValues)];
    case 'ObjectExpression':
      return node.properties.flatMap((property) => literalValues(property.value ?? property.argument));
    case 'ArrayExpression':
      return node.elements.flatMap(literalValues);
    case 'ConditionalExpression':
      return [...literalValues(node.consequent), ...literalValues(node.alternate)];
    case 'LogicalExpression':
      return node.operator === '&&' ? literalValues(node.right) : [...literalValues(node.left), ...literalValues(node.right)];
    case 'BinaryExpression':
      return node.operator === '+' ? [...literalValues(node.left), ...literalValues(node.right)] : [];
    case 'CallExpression':
      return node.arguments.flatMap(literalValues);
    case 'ArrowFunctionExpression':
      return node.body.type === 'BlockStatement' ? [] : literalValues(node.body);
    case 'JSXExpressionContainer':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
      return literalValues(node.expression);
    default:
      return [];
  }
}

export const literalTexts = (node) => literalValues(node).filter((value) => typeof value === 'string');
