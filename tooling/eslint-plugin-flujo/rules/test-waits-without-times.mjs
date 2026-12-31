export const COMMON_TEST_TIMEOUT_MS = 120_000;
export const COMMON_ASYNC_UTIL_TIMEOUT_MS = 30_000;

const JEST_MODULES = new Set(['@jest/globals']);
const TESTING_LIBRARY_MODULES = new Set(['@testing-library/react', '@testing-library/dom']);
const TESTING_LIBRARY_WAITS = new Set(['waitFor', 'waitForElementToBeRemoved']);
const FIND_BY_QUERY = /^find(?:All)?By[A-Z]/;
const TEST_FUNCTIONS = new Set(['it', 'test', 'fit', 'xit', 'xtest']);
const TEST_MODIFIERS = new Set(['only', 'skip', 'concurrent', 'failing']);
const HOOK_FUNCTIONS = new Set(['beforeAll', 'afterAll', 'beforeEach', 'afterEach']);
const EXPECT_MODIFIERS = new Set(['not', 'resolves', 'rejects']);
const ARITHMETIC_OPS = new Set(['+', '-', '*', '/', '**']);

function findVariable(scope, name) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable;
  }
  return undefined;
}

function isJestGlobal(scope, name) {
  const variable = findVariable(scope, name);
  if (!variable || variable.defs.length === 0) return true;
  return variable.defs.some((def) => def.type === 'ImportBinding' && JEST_MODULES.has(def.parent?.source?.value));
}

function isTestCallee(callee, scope, seen = new Set()) {
  if (!callee) return false;
  if (callee.type === 'ConditionalExpression') {
    return isTestCallee(callee.consequent, scope, seen) || isTestCallee(callee.alternate, scope, seen);
  }
  let current = callee;
  if (current.type === 'CallExpression' && current.callee.type === 'MemberExpression'
      && !current.callee.computed && current.callee.property.name === 'each') {
    current = current.callee.object;
  } else if (current.type === 'TaggedTemplateExpression' && current.tag.type === 'MemberExpression'
      && !current.tag.computed && current.tag.property.name === 'each') {
    current = current.tag.object;
  }
  while (current.type === 'MemberExpression' && !current.computed && TEST_MODIFIERS.has(current.property.name)) {
    current = current.object;
  }
  if (current !== callee) return isTestCallee(current, scope, seen);
  if (current.type !== 'Identifier') return false;
  if (TEST_FUNCTIONS.has(current.name) && isJestGlobal(scope, current.name)) return true;
  const variable = findVariable(scope, current.name);
  if (variable?.defs.length !== 1) return false;
  const [def] = variable.defs;
  if (def.type !== 'Variable' || def.parent?.kind !== 'const' || !def.node.init || seen.has(def.node)) return false;
  seen.add(def.node);
  return isTestCallee(def.node.init, variable.scope, seen);
}

function jestLimitArgument(node, scope) {
  const { callee } = node;
  if (callee.type === 'MemberExpression' && !callee.computed
      && callee.object.type === 'Identifier' && callee.object.name === 'jest'
      && callee.property.type === 'Identifier' && callee.property.name === 'setTimeout') {
    return node.arguments[0];
  }
  if (callee.type === 'Identifier' && HOOK_FUNCTIONS.has(callee.name) && isJestGlobal(scope, callee.name)) {
    return node.arguments[1];
  }
  if (isTestCallee(callee, scope)) return node.arguments[2];
  return undefined;
}

function applyOp(operator, left, right) {
  if (operator === '+') return left + right;
  if (operator === '-') return left - right;
  if (operator === '*') return left * right;
  if (operator === '/') return left / right;
  return left ** right;
}

function numericValues(node, scope, seen = new Set()) {
  if (!node) return [];
  if (node.type === 'Literal' && typeof node.value === 'number' && Number.isFinite(node.value)) return [node.value];
  if (node.type === 'UnaryExpression' && (node.operator === '+' || node.operator === '-')) {
    return numericValues(node.argument, scope, seen).map((value) => (node.operator === '-' ? -value : value));
  }
  if (node.type === 'BinaryExpression' && ARITHMETIC_OPS.has(node.operator)) {
    const left = numericValues(node.left, scope, seen);
    const right = numericValues(node.right, scope, seen);
    if (!left.length || !right.length) return [];
    const results = [];
    for (const a of left) {
      for (const b of right) {
        const value = applyOp(node.operator, a, b);
        if (Number.isFinite(value)) results.push(value);
      }
    }
    return results;
  }
  if (node.type === 'ConditionalExpression') {
    return [...numericValues(node.consequent, scope, seen), ...numericValues(node.alternate, scope, seen)];
  }
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed
      && node.callee.object.type === 'Identifier' && node.callee.object.name === 'Math'
      && (node.callee.property.name === 'max' || node.callee.property.name === 'min') && node.arguments.length > 0) {
    const lists = node.arguments.map((arg) => numericValues(arg, scope, seen));
    if (lists.some((list) => list.length === 0)) return [];
    const fn = node.callee.property.name === 'max' ? Math.max : Math.min;
    return lists.reduce((acc, list) => acc.flatMap((a) => list.map((b) => fn(a, b))));
  }
  if (node.type === 'Identifier') {
    const variable = findVariable(scope, node.name);
    if (variable?.defs.length !== 1) return [];
    const [def] = variable.defs;
    if (def.type !== 'Variable' || def.parent?.kind !== 'const' || !def.node.init || seen.has(def.node)) return [];
    seen.add(def.node);
    return numericValues(def.node.init, variable.scope, seen);
  }
  return [];
}

const propertyName = (property) => property.type === 'Property' && !property.computed
  && (property.key.type === 'Identifier' ? property.key.name : property.key.value);

const isNonWaitingValue = (node) => !node
  || (node.type === 'Literal' && node.value === 0)
  || (node.type === 'Identifier' && (node.name === 'undefined' || node.name === 'Infinity'))
  || node.type === 'ArrowFunctionExpression'
  || node.type === 'FunctionExpression';

function isExpectCall(node) {
  return node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'expect';
}

function isExpectChain(node) {
  let current = node;
  while (current?.type === 'MemberExpression' && !current.computed && EXPECT_MODIFIERS.has(current.property.name)) {
    current = current.object;
  }
  return isExpectCall(current);
}

function isInsideExpectMatcherArgument(node) {
  for (let current = node; current.parent; current = current.parent) {
    const { parent } = current;
    if (parent.type !== 'CallExpression' || !parent.arguments.includes(current)) continue;
    const { callee } = parent;
    if (callee.type !== 'MemberExpression' || callee.computed) continue;
    if (callee.object.type === 'Identifier' && callee.object.name === 'expect') return true;
    if (isExpectChain(callee.object)) return true;
  }
  return false;
}

function hasPositiveTime(node, scope, seen = new Set()) {
  if (!node || isNonWaitingValue(node)) return false;
  if (node.type === 'Literal') return typeof node.value === 'number' && Number.isFinite(node.value) && node.value > 0;
  if (node.type === 'UnaryExpression') return node.operator === '+' && hasPositiveTime(node.argument, scope, seen);
  if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
    return hasPositiveTime(node.left, scope, seen) || hasPositiveTime(node.right, scope, seen);
  }
  if (node.type === 'ConditionalExpression') {
    return hasPositiveTime(node.consequent, scope, seen) || hasPositiveTime(node.alternate, scope, seen);
  }
  if (node.type === 'CallExpression') return node.arguments.some((arg) => hasPositiveTime(arg, scope, seen));
  if (node.type === 'Identifier') {
    const variable = findVariable(scope, node.name);
    if (variable?.defs.length !== 1) return false;
    const [def] = variable.defs;
    if (def.type !== 'Variable' || !def.node.init || seen.has(def.node)) return false;
    seen.add(def.node);
    return hasPositiveTime(def.node.init, variable.scope, seen);
  }
  return false;
}

const isWaitForModule = (source) => typeof source === 'string' && /(?:^|\/)waitFor(?:\.[cm]?[jt]s)?$/.test(source);

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow test waits with their own time limit and Jest time limits at or below the common 120 s limit' },
    schema: [],
    messages: {
      waitWithTime:
        'This wait has a time of its own, so a slow machine gives up although nothing is wrong. Let `waitUntil` from '
        + '__tests__/helpers/waitFor.ts, Testing Library waits, or the call itself use the test limit, and give a file with a real server '
        + 'at least `jest.setTimeout(180_000)`. Keep a time only where that time itself is what the test checks.',
      shortLimit:
        'jest.setup.ts already gives every test 120 seconds, and a shorter limit makes a slow machine fail although '
        + 'nothing is wrong. Leave the number out; keep one only when a test needs longer than 120_000 ms.',
      shortPageLimit:
        'jest.setup.ts already gives page waits 30 seconds (asyncUtilTimeout: 30_000), and a shorter limit makes a slow '
        + 'machine fail although nothing is wrong. Leave asyncUtilTimeout out; keep one only when a test needs longer than 30_000 ms.',
    },
  },
  create(context) {
    const waitUntilNames = new Set();
    const waitForNamespaces = new Set();
    const tlConfigureNames = new Set();
    const tlWaitNames = new Set();
    const tlFindNames = new Set();
    const tlNamespaces = new Set();
    const reported = new Set();

    const report = (node, messageId) => {
      if (reported.has(node)) return;
      reported.add(node);
      context.report({ node, messageId });
    };

    const rememberTestingLibrary = (importedName, localName) => {
      if (importedName === 'configure') tlConfigureNames.add(localName);
      else if (TESTING_LIBRARY_WAITS.has(importedName)) tlWaitNames.add(localName);
      else if (FIND_BY_QUERY.test(importedName)) tlFindNames.add(localName);
    };

    const reportTimeoutOption = (optionsNode, scope, seen = new Set()) => {
      if (!optionsNode) return;
      if (optionsNode.type === 'ObjectExpression') {
        for (const property of optionsNode.properties) {
          if (propertyName(property) === 'timeout' && !isNonWaitingValue(property.value)) {
            report(property, 'waitWithTime');
          }
        }
        return;
      }
      if (optionsNode.type === 'Identifier') {
        const variable = findVariable(scope, optionsNode.name);
        if (variable?.defs.length !== 1) return;
        const [def] = variable.defs;
        if (def.type !== 'Variable' || !def.node.init || seen.has(def.node)) return;
        seen.add(def.node);
        reportTimeoutOption(def.node.init, variable.scope, seen);
      }
    };

    const isWaitUntilCall = (node, scope) => {
      const { callee } = node;
      if (callee.type === 'Identifier') {
        if (waitUntilNames.has(callee.name)) return true;
        if (callee.name !== 'waitUntil') return false;
        const variable = findVariable(scope, 'waitUntil');
        return !variable || variable.defs.length === 0;
      }
      return callee.type === 'MemberExpression' && !callee.computed
        && callee.object.type === 'Identifier' && waitForNamespaces.has(callee.object.name)
        && callee.property.type === 'Identifier' && callee.property.name === 'waitUntil';
    };

    const isTestingLibraryConfigure = (callee) => (callee.type === 'Identifier' && tlConfigureNames.has(callee.name))
      || (callee.type === 'MemberExpression' && !callee.computed
        && callee.object.type === 'Identifier' && tlNamespaces.has(callee.object.name)
        && callee.property.type === 'Identifier' && callee.property.name === 'configure');

    const isTestingLibraryWait = (callee) => (callee.type === 'Identifier' && tlWaitNames.has(callee.name))
      || (callee.type === 'MemberExpression' && !callee.computed
        && callee.object.type === 'Identifier' && tlNamespaces.has(callee.object.name)
        && callee.property.type === 'Identifier' && TESTING_LIBRARY_WAITS.has(callee.property.name));

    const isTestingLibraryFindQuery = (callee) => (callee.type === 'Identifier' && tlFindNames.has(callee.name))
      || (callee.type === 'MemberExpression' && !callee.computed
        && callee.property.type === 'Identifier' && FIND_BY_QUERY.test(callee.property.name));

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (TESTING_LIBRARY_MODULES.has(source)) {
          for (const specifier of node.specifiers) {
            if (specifier.type === 'ImportSpecifier') {
              rememberTestingLibrary(specifier.imported.name, specifier.local.name);
            } else if (specifier.type === 'ImportNamespaceSpecifier') {
              tlNamespaces.add(specifier.local.name);
            }
          }
          return;
        }
        if (!isWaitForModule(source)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier' && specifier.imported.name === 'waitUntil') {
            waitUntilNames.add(specifier.local.name);
          } else if (specifier.type === 'ImportNamespaceSpecifier') {
            waitForNamespaces.add(specifier.local.name);
          }
        }
      },
      VariableDeclarator(node) {
        if (node.init?.type !== 'CallExpression' || node.init.callee.type !== 'Identifier'
            || node.init.callee.name !== 'require') {
          return;
        }
        const source = node.init.arguments[0]?.value;
        if (TESTING_LIBRARY_MODULES.has(source)) {
          if (node.id.type === 'Identifier') tlNamespaces.add(node.id.name);
          if (node.id.type !== 'ObjectPattern') return;
          for (const property of node.id.properties) {
            const imported = propertyName(property);
            if (imported && property.value.type === 'Identifier') {
              rememberTestingLibrary(imported, property.value.name);
            }
          }
          return;
        }
        if (!isWaitForModule(source)) return;
        if (node.id.type === 'Identifier') waitForNamespaces.add(node.id.name);
        if (node.id.type !== 'ObjectPattern') return;
        for (const property of node.id.properties) {
          if (propertyName(property) === 'waitUntil' && property.value.type === 'Identifier') {
            waitUntilNames.add(property.value.name);
          }
        }
      },
      CallExpression(node) {
        const scope = context.sourceCode.getScope(node);
        const limitArg = jestLimitArgument(node, scope);
        if (limitArg) {
          const values = numericValues(limitArg, scope);
          if (values.length > 0 && values.some((value) => value <= COMMON_TEST_TIMEOUT_MS)) {
            report(limitArg, 'shortLimit');
          }
          return;
        }
        if (isTestingLibraryConfigure(node.callee)) {
          const configArg = node.arguments[0];
          if (configArg?.type !== 'ObjectExpression') return;
          for (const property of configArg.properties) {
            if (propertyName(property) !== 'asyncUtilTimeout') continue;
            const values = numericValues(property.value, scope);
            if (values.length > 0 && values.some((value) => value <= COMMON_ASYNC_UTIL_TIMEOUT_MS)) {
              report(property, 'shortPageLimit');
            }
          }
          return;
        }
        if (isTestingLibraryWait(node.callee)) {
          reportTimeoutOption(node.arguments[1], scope);
          return;
        }
        if (isTestingLibraryFindQuery(node.callee)) {
          for (const arg of node.arguments.slice(1)) reportTimeoutOption(arg, scope);
          return;
        }
        if (!isWaitUntilCall(node, scope)) return;
        const options = node.arguments[1];
        if (options?.type !== 'ObjectExpression') return;
        for (const property of options.properties) {
          if (propertyName(property) === 'timeoutMs' && !isNonWaitingValue(property.value)) {
            report(property, 'waitWithTime');
          }
        }
      },
      AssignmentPattern(node) {
        if (node.left.type !== 'Identifier' || node.left.name !== 'timeoutMs') return;
        if (!isNonWaitingValue(node.right)) report(node, 'waitWithTime');
      },
      Property(node) {
        if (node.shorthand || node.parent?.type !== 'ObjectExpression' || propertyName(node) !== 'timeoutMs') return;
        if (reported.has(node) || isNonWaitingValue(node.value) || isInsideExpectMatcherArgument(node)) return;
        const scope = context.sourceCode.getScope(node);
        if (hasPositiveTime(node.value, scope)) report(node, 'waitWithTime');
      },
    };
  },
};

export default rule;
