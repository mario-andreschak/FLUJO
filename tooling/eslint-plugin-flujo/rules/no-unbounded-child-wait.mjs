// A stopping helper process can hold a conversation or Persona forever (#1675):
// a leftover grandchild keeps the output pipes open, or the child ignores its
// stop. Awaiting its raw exit or close promise has no way out of that.
const WAITS = new Set(['exit', 'close']);

const MESSAGE = 'Awaiting a child process\'s raw `{{name}}` promise can wait forever: a leftover helper can keep '
  + 'its pipes open, or the child can ignore its stop. Call `settle()` on the owned-process registration, or '
  + 'pass the child to settleChildProcess (src/utils/process/settleChildProcess.ts). It waits while the child '
  + 'makes progress, then ends its process tree and gives up with a log line.';

function waitedPromise(node) {
  let current = node;
  while (current?.type === 'ChainExpression' || current?.type === 'TSNonNullExpression') current = current.expression;
  if (current?.type === 'MemberExpression' && !current.computed && current.property.type === 'Identifier'
    && WAITS.has(current.property.name)) return current.property.name;
  if (current?.type === 'CallExpression') {
    const { callee, arguments: args } = current;
    const isOnce = (callee.type === 'Identifier' && callee.name === 'once')
      || (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier'
        && callee.property.name === 'once' && callee.object.type === 'Identifier' && callee.object.name === 'events');
    const event = args[1];
    if (isOnce && event?.type === 'Literal' && WAITS.has(event.value)) return `once(…, '${event.value}')`;
  }
  return undefined;
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Wait for a stopping child process only through a bounded settle' },
    schema: [],
    messages: { unbounded: MESSAGE },
  },
  create(context) {
    return {
      AwaitExpression(node) {
        const name = waitedPromise(node.argument);
        if (name) context.report({ node, messageId: 'unbounded', data: { name } });
      },
    };
  },
};
