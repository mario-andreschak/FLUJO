const FAILURE = /^(?:e|err|error|cause|failure|reason|problem)$|(?:Err|Error|Failure)$/;
const WORDS = new Set(['message', 'error']);
/** What a page keeps about something that did not work: `{ text, reason }`. */
const KEPT = /^(?:failed|load)$/;
const TELLS = new Set(['Reason', 'Raw']);
const SETTER = /^set[A-Z]/;

const nameOf = (node) => (node?.type === 'Identifier' ? node.name : node?.type === 'MemberExpression' ? node.property.name : undefined);

/** `error.message`, `result.error`, `failed.reason` or `String(error)` in an expression, but not in what is handed to a helper such as reasonOf(error). */
function rawWords(node) {
  switch (node?.type) {
    case 'ConditionalExpression': return rawWords(node.consequent) ?? rawWords(node.alternate);
    case 'LogicalExpression': return rawWords(node.right) ?? (node.operator === '&&' ? undefined : rawWords(node.left));
    case 'TemplateLiteral': return node.expressions.map(rawWords).find(Boolean);
    case 'ChainExpression': return rawWords(node.expression);
    case 'MemberExpression': {
      const owner = nameOf(node.object) ?? '';
      return (WORDS.has(node.property.name) && FAILURE.test(owner)) || (node.property.name === 'reason' && KEPT.test(owner)) ? node : undefined;
    }
    case 'CallExpression': return node.callee.name === 'String' && FAILURE.test(nameOf(node.arguments[0]) ?? '') ? node : undefined;
    default: return undefined;
  }
}

/** `t('…')` or `tRef.current('…')`, also as one side of a choice. */
function isFromCatalog(node) {
  switch (node?.type) {
    case 'ConditionalExpression': return isFromCatalog(node.consequent) || isFromCatalog(node.alternate);
    case 'LogicalExpression': return isFromCatalog(node.left) || isFromCatalog(node.right);
    case 'CallExpression': return /^t(?:Ref\.current)?$/.test(node.callee.type === 'MemberExpression' ? `${node.callee.object.name}.${node.callee.property.name}` : node.callee.name ?? '');
    default: return false;
  }
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'A page tells why something did not work through reasonOf() and <Reason>, never with the English words of the program' },
    schema: [],
    messages: {
      raw: 'These are the English words of the program. Keep reasonOf(error) from src/frontend/utils/request.ts and show it with <Reason>: the page then says in its language what the person can do, and the words of the program stand behind “Details”.',
      told: 'This sentence is for the person. Throw `new ToldError(t(…))` from src/frontend/utils/request.ts: in a plain Error it counts as words of the program and stands behind “Details”.',
    },
  },
  create(context) {
    const check = (shown) => {
      const found = rawWords(shown);
      if (found) context.report({ node: found, messageId: 'raw' });
    };
    return {
      'NewExpression[callee.name="Error"]'(node) {
        if (isFromCatalog(node.arguments[0])) context.report({ node, messageId: 'told' });
      },
      'JSXElement > JSXExpressionContainer, JSXFragment > JSXExpressionContainer'(node) {
        if (!TELLS.has(node.parent.openingElement?.name.name)) check(node.expression);
      },
      CallExpression(node) {
        if (SETTER.test(node.callee.name ?? '')) node.arguments.forEach(check);
      },
    };
  },
};
