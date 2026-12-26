const FAILURE = /^(?:e|err|error|cause|failure|reason|problem)$|(?:Err|Error|Failure)$/;
const WORDS = new Set(['message', 'error']);
const TELLS = new Set(['Reason', 'Raw']);
const SETTER = /^set[A-Z]/;

const nameOf = (node) => (node?.type === 'Identifier' ? node.name : node?.type === 'MemberExpression' ? node.property.name : undefined);

/** `error.message`, `result.error` or `String(error)` in an expression, but not in what is handed to a helper such as reasonOf(error). */
function rawWords(node) {
  switch (node?.type) {
    case 'ConditionalExpression': return rawWords(node.consequent) ?? rawWords(node.alternate);
    case 'LogicalExpression': return rawWords(node.right) ?? (node.operator === '&&' ? undefined : rawWords(node.left));
    case 'TemplateLiteral': return node.expressions.map(rawWords).find(Boolean);
    case 'ChainExpression': return rawWords(node.expression);
    case 'MemberExpression': return WORDS.has(node.property.name) && FAILURE.test(nameOf(node.object) ?? '') ? node : undefined;
    case 'CallExpression': return node.callee.name === 'String' && FAILURE.test(nameOf(node.arguments[0]) ?? '') ? node : undefined;
    default: return undefined;
  }
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'A page tells why something did not work through reasonOf() and <Reason>, never with the English words of the program' },
    schema: [],
    messages: {
      raw: 'These are the English words of the program. Keep reasonOf(error) from src/frontend/utils/request.ts and show it with <Reason>: the page then says in its language what the person can do, and the words of the program stand behind “Details”.',
    },
  },
  create(context) {
    const check = (node, shown) => {
      const found = rawWords(shown);
      if (found) context.report({ node: found ?? node, messageId: 'raw' });
    };
    return {
      'JSXElement > JSXExpressionContainer, JSXFragment > JSXExpressionContainer'(node) {
        if (!TELLS.has(node.parent.openingElement?.name.name)) check(node, node.expression);
      },
      CallExpression(node) {
        if (SETTER.test(node.callee.name ?? '')) node.arguments.forEach((given) => check(node, given));
      },
    };
  },
};
