const TIMER_PROMISE_MODULES = new Set(['timers/promises', 'node:timers/promises']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window']);

function isLocallyDeclared(scope, name) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable.defs.length > 0;
  }
  return false;
}

const isZero = (node) => !node || (node.type === 'Literal' && node.value === 0);

function isGlobalSetTimeout(callee, scope) {
  if (callee.type === 'Identifier') return callee.name === 'setTimeout' && !isLocallyDeclared(scope, 'setTimeout');
  return callee.type === 'MemberExpression' && !callee.computed
    && callee.object.type === 'Identifier' && GLOBAL_OBJECTS.has(callee.object.name)
    && callee.property.type === 'Identifier' && callee.property.name === 'setTimeout';
}

/** The resolve parameter of the nearest `new Promise((resolve) => …)` executor around `node`. */
function promiseResolveNames(node) {
  const names = new Set();
  for (let current = node.parent; current; current = current.parent) {
    if ((current.type === 'ArrowFunctionExpression' || current.type === 'FunctionExpression')
        && current.parent?.type === 'NewExpression'
        && current.parent.callee.type === 'Identifier' && current.parent.callee.name === 'Promise'
        && current.params[0]?.type === 'Identifier') {
      names.add(current.params[0].name);
    }
  }
  return names;
}

/** `resolve`, or a function that only calls it: `() => resolve()`, `function () { resolve(x); }`. */
function callsOnly(callback, names) {
  if (callback.type === 'Identifier') return names.has(callback.name);
  if (callback.type !== 'ArrowFunctionExpression' && callback.type !== 'FunctionExpression') return false;
  let body = callback.body;
  if (body.type === 'BlockStatement') {
    if (body.body.length !== 1 || body.body[0].type !== 'ExpressionStatement') return false;
    body = body.body[0].expression;
  }
  return body.type === 'CallExpression' && body.callee.type === 'Identifier' && names.has(body.callee.name);
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow tests that sleep a fixed time instead of waiting for what they need' },
    schema: [],
    messages: {
      fixedSleep:
        'This test sleeps a fixed time and guesses that the code under test is done by then. On a loaded '
        + 'CI machine the guess is wrong and the test fails at random (#1626). Wait for the event or state '
        + 'the test needs instead: await the promise, wait for the mock to be called, or check a condition '
        + 'once per event-loop turn (__tests__/helpers/waitFor.ts). When the delay itself is the behaviour '
        + 'under test, drive it with jest fake timers (jest.advanceTimersByTimeAsync).',
    },
  },
  create(context) {
    const timerPromiseNames = new Set();
    return {
      ImportDeclaration(node) {
        if (!TIMER_PROMISE_MODULES.has(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier' && specifier.imported.name === 'setTimeout') {
            timerPromiseNames.add(specifier.local.name);
          }
        }
      },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === 'Identifier' && timerPromiseNames.has(callee.name)) {
          if (!isZero(node.arguments[0])) context.report({ node, messageId: 'fixedSleep' });
          return;
        }
        if (!isGlobalSetTimeout(callee, context.sourceCode.getScope(node))) return;
        const [callback, delay] = node.arguments;
        if (!callback || isZero(delay)) return;
        if (callsOnly(callback, promiseResolveNames(node))) context.report({ node, messageId: 'fixedSleep' });
      },
    };
  },
};
