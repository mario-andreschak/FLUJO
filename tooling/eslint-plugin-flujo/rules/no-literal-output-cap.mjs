// FLUJO's own model calls once sent fixed output caps: 400 for a decision,
// 4000 for a summary, 4096 for improving agents. A model that thinks counts its
// thinking inside that cap, used it all up and answered nothing (#1495, #1701).
const CAP_KEYS = new Set(['maxTokens', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'maxOutputTokens', 'num_predict']);

const MESSAGE = 'A fixed output cap leaves a model that thinks no room for its answer, so it comes back empty. '
  + 'For one of FLUJO\'s own calls, pass the room the answer needs as `answerTokens` to ModelHandler, or send '
  + '`internalOutputCap(model, answerTokens)` from src/backend/execution/flow/handlers/maxTokens.ts; for a step, '
  + 'let `resolveOutputCap` choose the cap.';

function keyName(node) {
  if (node.computed) return node.key.type === 'Literal' ? String(node.key.value) : undefined;
  return node.key.type === 'Identifier' ? node.key.name : node.key.type === 'Literal' ? String(node.key.value) : undefined;
}

function isNumber(node) {
  if (node?.type === 'Literal') return typeof node.value === 'number';
  return node?.type === 'UnaryExpression' && node.operator === '-' && isNumber(node.argument);
}

function isFixedCap(node) {
  if (isNumber(node)) return true;
  return node?.type === 'CallExpression' && node.callee.type === 'MemberExpression'
    && node.callee.object.type === 'Identifier' && node.callee.object.name === 'Math'
    && node.callee.property.type === 'Identifier' && ['min', 'max'].includes(node.callee.property.name)
    && node.arguments.some(isNumber);
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Give model calls an output cap that leaves room for thinking, never a fixed number' },
    schema: [],
    messages: { literalCap: MESSAGE },
  },
  create(context) {
    return {
      Property(node) {
        if (CAP_KEYS.has(keyName(node)) && isFixedCap(node.value)) context.report({ node, messageId: 'literalCap' });
      },
    };
  },
};
