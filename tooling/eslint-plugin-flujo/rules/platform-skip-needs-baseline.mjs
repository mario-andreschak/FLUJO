// The full test run checks that every skipped test is listed, with a reason, under
// `intentionalSkips` in test-baseline.json (scripts/verify-test-baseline.cjs). It runs on Linux only,
// so a test that runs only on Windows passes on a Windows PC and turns main red after the merge
// (#1590: release 3.49.0 stopped on the shared-folder tests). This rule finds tests a platform check
// skips on Linux and asks for their entry before the merge.
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ISOLATED_TEST_FILES } from '../../../jest.testMatch.mjs';

const PLATFORMS = ['linux', 'darwin', 'win32'];
/** The platforms test-baseline.json is checked on (the "test" jobs in .github/workflows). */
const BASELINE_PLATFORMS = ['linux'];
const RUNNERS = new Set(['it', 'test', 'describe']);
const SKIPPED_RUNNERS = new Set(['xit', 'xtest', 'xdescribe']);
const MAX_DEPTH = 5;

const MESSAGES = {
  missing: 'This test is skipped on {{platforms}}, where the full test run checks test-baseline.json, and it has no '
    + 'entry there. Add {"suite": "{{suite}}", "name": "{{name}}", "reason": "<why it cannot run there>", '
    + '"platforms": [{{platformList}}]} to "stages" → "{{stage}}" → "intentionalSkips", or make the test run on every platform.',
  unnamed: 'This test is skipped on {{platforms}}, where the full test run checks test-baseline.json, but its name is '
    + 'not plain text, so no intentionalSkips entry can match it. Give it (and the describe blocks around it) a string '
    + 'title, then add its entry, or make the test run on every platform.',
};

const baselineCache = new Map();

/** The test-baseline.json stage whose run collects this suite (see jest.testMatch.mjs). */
export function stageOf(suite) {
  if (suite.startsWith('__tests__/enduringAgents/')) return 'enduring-agents';
  return ISOLATED_TEST_FILES.includes(suite) ? 'isolated' : 'ci';
}

/** The `intentionalSkips` entries of one stage, read again when the file changes. */
function readSkips(file, stage) {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch {
    return [];
  }
  try {
    const { mtimeMs } = fstatSync(fd);
    if (baselineCache.get(file)?.mtime !== mtimeMs) {
      let stages = {};
      try {
        stages = JSON.parse(readFileSync(fd, 'utf8')).stages ?? {};
      } catch {
        stages = {};
      }
      baselineCache.set(file, { mtime: mtimeMs, stages });
    }
  } finally {
    closeSync(fd);
  }
  return baselineCache.get(file).stages[stage]?.intentionalSkips ?? [];
}

function staticText(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return undefined;
}

function memberName(node) {
  return node?.type === 'MemberExpression' && !node.computed ? node.property.name : undefined;
}

/** `it`, `test`, `describe`, `it.only`, `describe.skip`, `xit`... and which of them skips. */
function runnerShape(node) {
  if (node?.type === 'Identifier' && RUNNERS.has(node.name)) return { base: node.name, skips: false };
  if (node?.type === 'Identifier' && SKIPPED_RUNNERS.has(node.name)) return { base: node.name.slice(1), skips: true };
  if (node?.type === 'MemberExpression' && node.object.type === 'Identifier' && RUNNERS.has(node.object.name)) {
    const property = memberName(node);
    if (property === 'skip') return { base: node.object.name, skips: true };
    if (property === 'only') return { base: node.object.name, skips: false };
  }
  return undefined;
}

function isPlatformRead(node) {
  if (node?.type === 'MemberExpression' && memberName(node) === 'platform'
    && node.object.type === 'Identifier' && node.object.name === 'process') return true;
  return node?.type === 'CallExpression' && node.arguments.length === 0
    && ((node.callee.type === 'Identifier' && node.callee.name === 'platform') || memberName(node.callee) === 'platform');
}

function constInit(context, identifier) {
  let scope = context.sourceCode.getScope(identifier);
  while (scope) {
    const variable = scope.set.get(identifier.name);
    if (variable) {
      const definition = variable.defs[0];
      if (variable.defs.length === 1 && definition.type === 'Variable' && definition.parent.kind === 'const') return definition.node.init;
      return undefined;
    }
    scope = scope.upper;
  }
  return undefined;
}

/**
 * Evaluates a condition on one platform: true, false, or undefined when it also depends on something
 * else. `usesPlatform` records whether the platform decides anything at all.
 */
function evaluate(context, node, platform, seen, depth = 0) {
  if (!node || depth > MAX_DEPTH) return undefined;
  switch (node.type) {
    case 'Literal': return typeof node.value === 'boolean' ? node.value : undefined;
    case 'Identifier': {
      const init = constInit(context, node);
      return init ? evaluate(context, init, platform, seen, depth + 1) : undefined;
    }
    case 'UnaryExpression': {
      if (node.operator !== '!') return undefined;
      const value = evaluate(context, node.argument, platform, seen, depth + 1);
      return value === undefined ? undefined : !value;
    }
    case 'LogicalExpression': {
      const left = evaluate(context, node.left, platform, seen, depth + 1);
      const right = evaluate(context, node.right, platform, seen, depth + 1);
      if (node.operator === '&&') return left === false || right === false ? false : left && right ? true : undefined;
      if (node.operator === '||') return left === true || right === true ? true : left === false && right === false ? false : undefined;
      return undefined;
    }
    case 'BinaryExpression': {
      if (!['===', '!==', '==', '!='].includes(node.operator)) return undefined;
      const [read, other] = isPlatformRead(node.left) ? [node.left, node.right] : [node.right, node.left];
      const value = staticText(other);
      if (!isPlatformRead(read) || value === undefined) return undefined;
      seen.usesPlatform = true;
      return node.operator.startsWith('=') ? platform === value : platform !== value;
    }
    case 'CallExpression': {
      // ['win32', 'darwin'].includes(process.platform)
      if (memberName(node.callee) === 'includes' && node.callee.object.type === 'ArrayExpression' && isPlatformRead(node.arguments[0])) {
        const values = node.callee.object.elements.map(staticText);
        if (values.some((value) => value === undefined)) return undefined;
        seen.usesPlatform = true;
        return values.includes(platform);
      }
      return undefined;
    }
    default: return undefined;
  }
}

/** The platforms a condition may skip on, given whether a true condition runs or skips; undefined if the platform does not decide it. */
function skippedOn(context, condition, skipWhenTrue) {
  const seen = { usesPlatform: false };
  const skipped = PLATFORMS.filter((platform) => {
    const value = evaluate(context, condition, platform, seen);
    return value === undefined || value === skipWhenTrue;
  });
  return seen.usesPlatform ? skipped : undefined;
}

/**
 * When `node` picks a test function by platform, which runner it stands for and the platforms it
 * skips on: `cond ? it : it.skip`, `it.skipIf(cond)`, `test.runIf(cond)`, or a const holding one.
 */
function platformRunner(context, node, depth = 0) {
  if (!node || depth > MAX_DEPTH) return undefined;
  if (node.type === 'Identifier') {
    const init = constInit(context, node);
    return init ? platformRunner(context, init, depth + 1) : undefined;
  }
  if (node.type === 'ConditionalExpression') {
    const whenTrue = runnerShape(node.consequent) ?? (node.consequent.type === 'Identifier' ? { base: undefined, skips: false } : undefined);
    const whenFalse = runnerShape(node.alternate) ?? (node.alternate.type === 'Identifier' ? { base: undefined, skips: false } : undefined);
    if (!whenTrue || !whenFalse || whenTrue.skips === whenFalse.skips) return undefined;
    const platforms = skippedOn(context, node.test, whenTrue.skips);
    return platforms ? { base: whenTrue.base ?? whenFalse.base, platforms } : undefined;
  }
  if (node.type === 'CallExpression' && node.arguments.length === 1) {
    const property = memberName(node.callee);
    const runner = runnerShape(node.callee.object);
    if (runner && (property === 'skipIf' || property === 'runIf')) {
      const platforms = skippedOn(context, node.arguments[0], property === 'skipIf');
      return platforms ? { base: runner.base, platforms } : undefined;
    }
  }
  return undefined;
}

/** For a call like `describe('a', ...)` or `onWindows('b', ...)`: its title and whether it is a describe block. */
function testCall(context, node) {
  if (node.type !== 'CallExpression' || node.arguments.length < 2) return undefined;
  const shape = runnerShape(node.callee);
  if (shape) return { title: node.arguments[0], isDescribe: shape.base === 'describe' };
  const picked = platformRunner(context, node.callee);
  if (picked) return { title: node.arguments[0], isDescribe: picked.base === 'describe', platforms: picked.platforms };
  return undefined;
}

/** Jest's full name: the titles of the describe blocks around the test and its own, joined by spaces. */
function fullName(context, node, ownTitle) {
  const parts = [staticText(ownTitle)];
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type !== 'CallExpression') continue;
    const call = testCall(context, parent);
    if (call?.isDescribe) parts.unshift(staticText(call.title));
  }
  return parts.some((part) => part === undefined) ? undefined : parts.join(' ');
}

/** The platforms a call is skipped on by itself or by a describe block around it. */
function inheritedPlatforms(context, node) {
  const platforms = new Set();
  for (let current = node; current; current = current.parent) {
    if (current.type !== 'CallExpression') continue;
    const call = testCall(context, current);
    for (const platform of call?.platforms ?? []) platforms.add(platform);
  }
  return [...platforms];
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'A test a platform check skips where test-baseline.json is checked needs its intentionalSkips entry' },
    schema: [{ type: 'object', properties: { baselineFile: { type: 'string' } }, additionalProperties: false }],
    messages: MESSAGES,
  },
  create(context) {
    const cwd = context.cwd;
    const baselineFile = path.resolve(cwd, context.options[0]?.baselineFile ?? 'test-baseline.json');
    const suite = path.relative(cwd, context.filename).split(path.sep).join('/');
    return {
      CallExpression(node) {
        const call = testCall(context, node);
        if (!call || call.isDescribe) return;
        const skipped = inheritedPlatforms(context, node).filter((platform) => BASELINE_PLATFORMS.includes(platform));
        if (!skipped.length) return;
        const platforms = skipped.join(', ');
        const name = fullName(context, node, call.title);
        if (name === undefined) {
          context.report({ node, messageId: 'unnamed', data: { platforms } });
          return;
        }
        const stage = stageOf(suite);
        const listed = readSkips(baselineFile, stage).some((entry) => entry.suite === suite && entry.name === name
          && typeof entry.reason === 'string' && entry.reason.trim()
          && (!entry.platforms || skipped.every((platform) => entry.platforms.includes(platform))));
        if (listed) return;
        const allSkipped = inheritedPlatforms(context, node);
        context.report({
          node,
          messageId: 'missing',
          data: { platforms, suite, name, stage, platformList: allSkipped.map((platform) => `"${platform}"`).join(', ') },
        });
      },
    };
  },
};
