// `Access-Control-Allow-Origin: *` stood in every route for programs and was copied into each new one. It lets any
// website a person has open read the answer. Which website may do that is decided in one place, for every route.
const HEADER = 'access-control-allow-origin';
const MESSAGE = 'A route does not say itself which website may read its answers. Leave the header out: the proxy adds it for the '
  + 'websites the person allowed. List the route in `PUBLIC_OPENAI_EXACT_PATHS` (`@/utils/http/publicApiAllowlist`) if other programs use it.';

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Which website may read an answer is decided in services/websites/door.ts' },
    schema: [],
    messages: { ownHeader: MESSAGE },
  },
  create(context) {
    const check = (node, text) => {
      if (typeof text === 'string' && text.toLowerCase() === HEADER) context.report({ node, messageId: 'ownHeader' });
    };
    return {
      Literal: (node) => check(node, node.value),
      TemplateElement: (node) => check(node, node.value.cooked),
    };
  },
};
