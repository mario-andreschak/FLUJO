const TIMER_PROMISE_MODULES = new Set(['timers/promises', 'node:timers/promises']);
const TIMER_CALLBACK_MODULES = new Set(['timers', 'node:timers']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window']);

function isLocallyDeclared(scope, name) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable.defs.length > 0;
  }
  return false;
}

const isZero = (node) => !node || (node.type === 'Literal' && node.value === 0);

const isPromiseConstructor = (node) => node?.type === 'NewExpression'
  && node.callee.type === 'Identifier' && node.callee.name === 'Promise';

/** `Promise.race([...])` holding `node` directly in its array: a bounded give-up, not a guess. */
function isRaceEntry(node) {
  const array = node.parent;
  const race = array?.parent;
  return array?.type === 'ArrayExpression' && race?.type === 'CallExpression' && race.arguments[0] === array
    && race.callee.type === 'MemberExpression' && !race.callee.computed
    && race.callee.object.type === 'Identifier' && race.callee.object.name === 'Promise'
    && race.callee.property.type === 'Identifier' && race.callee.property.name === 'race';
}

/** The resolve parameters of every `new Promise((resolve) => …)` executor around `node`, and those promises. */
function enclosingPromises(node) {
  const names = new Set();
  const promises = [];
  for (let current = node.parent; current; current = current.parent) {
    if ((current.type === 'ArrowFunctionExpression' || current.type === 'FunctionExpression')
        && isPromiseConstructor(current.parent) && current.params[0]?.type === 'Identifier') {
      names.add(current.params[0].name);
      promises.push(current.parent);
    }
  }
  return { names, promises };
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

const isRequireOf = (node, modules) => node?.type === 'CallExpression'
  && node.callee.type === 'Identifier' && node.callee.name === 'require'
  && node.arguments[0]?.type === 'Literal' && modules.has(node.arguments[0].value);

const isCount = (node) => node.type === 'BinaryExpression' && (node.operator === '<' || node.operator === '<=')
  && node.right.type === 'Literal' && typeof node.right.value === 'number';

/** `await new Promise(…)`, `await Promise.resolve()` or `await tick()`: lets others work and has no result. */
function isPause(statement) {
  if (statement.type !== 'ExpressionStatement' || statement.expression.type !== 'AwaitExpression') return false;
  const { argument } = statement.expression;
  return isPromiseConstructor(argument) || (argument.type === 'CallExpression' && argument.arguments.length === 0);
}

const propertyName = (property) => property.type === 'Property' && !property.computed
  && (property.key.type === 'Identifier' ? property.key.name : property.key.value);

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
      countedWait:
        'This test gives up on what it waits for after a number of turns of the event loop: a few '
        + 'milliseconds, which are too short on a loaded machine. Use `await waitUntil(() => …)` from '
        + '__tests__/helpers/waitFor.ts: it waits as long as the test may run.',
    },
  },
  create(context) {
    /** Local names of the promise `setTimeout(ms)` from timers/promises. */
    const promiseSleeps = new Set();
    /** Local names bound to the whole timers/promises module. */
    const promiseModules = new Set();
    /** Local names of the callback `setTimeout(fn, ms)` imported from timers. */
    const callbackTimers = new Set();

    const remember = (modules, importedName, localName, namespace) => {
      if (TIMER_PROMISE_MODULES.has(modules)) {
        if (namespace) promiseModules.add(localName);
        else if (importedName === 'setTimeout') promiseSleeps.add(localName);
      } else if (TIMER_CALLBACK_MODULES.has(modules) && !namespace && importedName === 'setTimeout') {
        callbackTimers.add(localName);
      }
    };

    const isPromiseSleep = (callee) => (callee.type === 'Identifier' && promiseSleeps.has(callee.name))
      || (callee.type === 'MemberExpression' && !callee.computed
        && callee.object.type === 'Identifier' && promiseModules.has(callee.object.name)
        && callee.property.type === 'Identifier' && callee.property.name === 'setTimeout');

    const isCallbackTimer = (callee, scope) => {
      if (callee.type === 'Identifier') {
        return callbackTimers.has(callee.name)
          || (callee.name === 'setTimeout' && !isLocallyDeclared(scope, 'setTimeout'));
      }
      return callee.type === 'MemberExpression' && !callee.computed
        && callee.object.type === 'Identifier' && GLOBAL_OBJECTS.has(callee.object.name)
        && callee.property.type === 'Identifier' && callee.property.name === 'setTimeout';
    };

    return {
      ImportDeclaration(node) {
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier') {
            remember(node.source.value, specifier.imported.name, specifier.local.name, false);
          } else {
            remember(node.source.value, undefined, specifier.local.name, true);
          }
        }
      },
      VariableDeclarator(node) {
        const modules = new Set([...TIMER_PROMISE_MODULES, ...TIMER_CALLBACK_MODULES]);
        if (!isRequireOf(node.init, modules)) return;
        const source = node.init.arguments[0].value;
        if (node.id.type === 'Identifier') remember(source, undefined, node.id.name, true);
        if (node.id.type !== 'ObjectPattern') return;
        for (const property of node.id.properties) {
          if (property.type === 'Property' && property.value.type === 'Identifier') {
            remember(source, propertyName(property), property.value.name, false);
          }
        }
      },
      ForStatement({ test, body }) {
        if (test?.type !== 'LogicalExpression' || test.operator !== '&&' || isCount(test.left) === isCount(test.right)) return;
        const statements = body.type === 'BlockStatement' ? body.body : [body];
        if (statements.some(isPause)) context.report({ node: test, messageId: 'countedWait' });
      },
      CallExpression(node) {
        const { callee } = node;
        if (isPromiseSleep(callee)) {
          if (!isZero(node.arguments[0]) && !isRaceEntry(node)) context.report({ node, messageId: 'fixedSleep' });
          return;
        }
        if (!isCallbackTimer(callee, context.sourceCode.getScope(node))) return;
        const [callback, delay] = node.arguments;
        if (!callback || isZero(delay)) return;
        const { names, promises } = enclosingPromises(node);
        if (!callsOnly(callback, names)) return;
        if (promises.some(isRaceEntry)) return;
        context.report({ node, messageId: 'fixedSleep' });
      },
    };
  },
};
