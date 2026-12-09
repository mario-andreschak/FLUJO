// A stopping helper process can hold a conversation or Persona forever (#1675):
// a leftover grandchild keeps the output pipes open, or the child ignores its
// stop. Awaiting its raw exit or close has no way out of that.
const WAITS = new Set(['exit', 'close']);
const BOUNDS = new Set(['setTimeout', 'signal', 'AbortSignal']);

const MESSAGE = 'Awaiting a child process\'s raw `{{name}}` can wait forever: a leftover helper can keep '
  + 'its pipes open, or the child can ignore its stop. Call `settle()` on the owned-process registration, or '
  + 'pass the child to settleChildProcess (src/utils/process/settleChildProcess.ts). It waits while the child '
  + 'makes progress, then ends its process tree and gives up with a log line.';

function unwrap(node) {
  let current = node;
  while (current?.type === 'ChainExpression' || current?.type === 'TSNonNullExpression') current = current.expression;
  return current;
}

function rawPromise(node) {
  const current = unwrap(node);
  return current?.type === 'MemberExpression' && !current.computed && current.property.type === 'Identifier'
    && WAITS.has(current.property.name) ? current.property.name : undefined;
}

function isOnceCall(node) {
  const { callee } = node;
  return (callee.type === 'Identifier' && callee.name === 'once')
    || (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier'
      && callee.property.name === 'once' && callee.object.type === 'Identifier' && callee.object.name === 'events');
}

/** Finds an `x.once('exit' | 'close', …)` listener and any timer or signal inside a Promise executor. */
function scanExecutor(node, found = { event: undefined, bounded: false }) {
  if (!node || typeof node.type !== 'string') return found;
  if (node.type === 'Identifier' && BOUNDS.has(node.name)) found.bounded = true;
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed
    && ['once', 'on'].includes(node.callee.property.name) && node.arguments[0]?.type === 'Literal'
    && WAITS.has(node.arguments[0].value)) found.event = node.arguments[0].value;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    if (Array.isArray(value)) value.forEach(child => scanExecutor(child, found));
    else if (value && typeof value === 'object') scanExecutor(value, found);
  }
  return found;
}

function waited(node) {
  const current = unwrap(node);
  const raw = rawPromise(current);
  if (raw) return raw;
  if (current?.type === 'CallExpression') {
    const { callee, arguments: args } = current;
    if (isOnceCall(current) && args.length === 2 && args[1]?.type === 'Literal' && WAITS.has(args[1].value)) {
      return `once(…, '${args[1].value}')`;
    }
    const isPromiseAll = callee.type === 'MemberExpression' && callee.object.type === 'Identifier'
      && callee.object.name === 'Promise' && callee.property.name === 'all';
    if (isPromiseAll && args[0]?.type === 'ArrayExpression') {
      const member = args[0].elements.map(rawPromise).find(Boolean);
      if (member) return member;
    }
  }
  if (current?.type === 'NewExpression' && current.callee.type === 'Identifier' && current.callee.name === 'Promise') {
    const { event, bounded } = scanExecutor(current.arguments[0]);
    if (event && !bounded) return `'${event}' event`;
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
        const name = waited(node.argument);
        if (name) context.report({ node, messageId: 'unbounded', data: { name } });
      },
    };
  },
};
