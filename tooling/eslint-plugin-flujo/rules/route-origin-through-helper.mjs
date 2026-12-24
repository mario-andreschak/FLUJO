// `request.url` holds the address FLUJO listens on (`http://localhost:4200`), not the one the caller typed. An address
// built from it sent people and programs on other machines to their own computer: the agent card of A2A named
// localhost, and so did sign-in links behind a proxy.
const MESSAGE = 'This is the address FLUJO listens on, not the one the caller used, so it is wrong from another machine and behind '
  + 'a proxy. Use `requestOrigin(request)` from `@/utils/http/requestOrigin`.';

function isRequestAddress(node) {
  if (node?.type === 'MemberExpression') return node.property.type === 'Identifier' && node.property.name === 'nextUrl';
  return node?.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'URL'
    && node.arguments[0]?.type === 'MemberExpression' && node.arguments[0].property.type === 'Identifier' && node.arguments[0].property.name === 'url';
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Routes build addresses for the caller from the address the caller used' },
    schema: [],
    messages: { listenerAddress: MESSAGE },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (!node.computed && node.property.name === 'origin' && isRequestAddress(node.object)) context.report({ node, messageId: 'listenerAddress' });
      },
    };
  },
};
