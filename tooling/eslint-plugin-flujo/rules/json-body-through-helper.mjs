// Routes that called `request.json()` inside a catch-all answered an empty or
// broken body with 500 instead of 400, and each route that did catch it wrote
// its own message (#1556). Every route reads its JSON body through one helper.
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const REQUEST_NAMES = new Set(['request', 'req']);

const MESSAGE = 'Read a JSON request body with readJsonBody(request) from \'@/utils/http/jsonBody\': '
  + 'return its `response` when `ok` is false, so a broken body answers 400, not 500. '
  + 'Where a missing or broken body means "no body", use readJsonBodyOr(request, fallback).';

function firstParamName(fn) {
  const param = fn?.params?.[0];
  if (param?.type === 'Identifier') return param.name;
  if (param?.type === 'AssignmentPattern' && param.left.type === 'Identifier') return param.left.name;
  return undefined;
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Route JSON bodies are read through readJsonBody, which answers 400 for a broken body' },
    schema: [],
    messages: { rawJson: MESSAGE },
  },
  create(context) {
    const names = new Set(REQUEST_NAMES);
    const calls = [];
    const record = (name, fn) => {
      const param = METHODS.has(name) ? firstParamName(fn) : undefined;
      if (param) names.add(param);
    };
    return {
      'ExportNamedDeclaration > FunctionDeclaration'(node) {
        record(node.id?.name, node);
      },
      'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator'(node) {
        if (node.id.type === 'Identifier') record(node.id.name, node.init);
      },
      'CallExpression[arguments.length=0] > MemberExpression.callee[property.name="json"][object.type="Identifier"]'(node) {
        calls.push(node);
      },
      'Program:exit'() {
        for (const node of calls) {
          if (names.has(node.object.name)) context.report({ node: node.parent, messageId: 'rawJson' });
        }
      },
    };
  },
};
