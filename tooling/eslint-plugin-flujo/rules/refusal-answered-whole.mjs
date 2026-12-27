const ANSWERS = /^(?:json|failure)$/;
const WORDS = new Set(['error', 'reason']);

const nameOf = (callee) => (callee.type === 'MemberExpression' ? callee.property.name : callee.name) ?? '';

export default {
  meta: {
    type: 'problem',
    docs: { description: 'A route passes on the whole refusal of a service, with its code and its values' },
    schema: [],
    messages: {
      partial: 'Only the English words of this refusal are passed on, so the page cannot say why in the language of the person. Answer with refusalOf(result) from src/shared/refusal.ts, or spread it: { ...refusalOf(result), more }.',
    },
  },
  create(context) {
    /** `const { error } = await service()`, but not the error of a catch or of a parameter. */
    const isTakenOut = (identifier) => {
      for (let scope = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const variable = scope.set.get(identifier.name);
        if (variable) return variable.defs.some(({ node }) => node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern');
      }
      return false;
    };
    const isWordsOnly = ({ key, value }) => key?.name === 'error' && (value.type === 'Identifier' ? isTakenOut(value)
      : value.type === 'MemberExpression' && WORDS.has(value.property.name));
    return {
      'CallExpression > ObjectExpression.arguments:first-child'(node) {
        if (!ANSWERS.test(nameOf(node.parent.callee))) return;
        const { properties } = node;
        if (properties.some(({ type, key }) => type === 'SpreadElement' || key.name === 'code')) return;
        const words = properties.find(isWordsOnly);
        if (words) context.report({ node: words, messageId: 'partial' });
      },
    };
  },
};
