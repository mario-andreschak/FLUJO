const FAILURE = /^(?:e|err|error|cause|failure|reason|problem)$|(?:Err|Error|Failure)$/;
const WORDS = new Set(['message', 'error']);
/** What a page keeps about something that did not work: `{ text, reason }`. */
const KEPT = /^(?:failed|load)$/;
/** Where an answer keeps why it did not work, whatever the answer is called. */
const ANSWERED = new Set(['error', 'failed']);
const TELLS = new Set(['Reason', 'Raw']);
const SETTER = /^set[A-Z]/;

const nameOf = (node) => (node?.type === 'Identifier' ? node.name : node?.type === 'MemberExpression' ? node.property.name : undefined);

/**
 * `error.message`, `failed.reason` or `String(error)` in an expression, but not in what is handed to a helper such as
 * reasonOf(error). `answer.error` may be kept, since the services of the page answer with a reason, but not shown as it is.
 */
function rawWords(node, isShown) {
  const within = (inner) => rawWords(inner, isShown);
  switch (node?.type) {
    case 'ConditionalExpression': return within(node.consequent) ?? within(node.alternate);
    case 'LogicalExpression': return within(node.right) ?? (node.operator === '&&' ? undefined : within(node.left));
    case 'TemplateLiteral': return node.expressions.map(within).find(Boolean);
    case 'ChainExpression': return within(node.expression);
    case 'MemberExpression': {
      const owner = nameOf(node.object) ?? '';
      const isWords = (isShown && ANSWERED.has(node.property.name)) || (WORDS.has(node.property.name) && FAILURE.test(owner))
        || (node.property.name === 'reason' && KEPT.test(owner)) || (node.property.name === 'detail' && owner === 'problem');
      return isWords ? node : undefined;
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
    const check = (words, isShown = false) => {
      const found = rawWords(words, isShown);
      if (found) context.report({ node: found, messageId: 'raw' });
    };
    return {
      'NewExpression[callee.name="Error"]'(node) {
        if (isFromCatalog(node.arguments[0])) context.report({ node, messageId: 'told' });
      },
      'JSXElement > JSXExpressionContainer, JSXFragment > JSXExpressionContainer'(node) {
        if (!TELLS.has(node.parent.openingElement?.name.name)) check(node.expression, true);
      },
      CallExpression(node) {
        if (SETTER.test(node.callee.name ?? '')) node.arguments.forEach((kept) => check(kept));
      },
    };
  },
};
