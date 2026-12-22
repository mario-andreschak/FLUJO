// How CI runs each test file, read from the workflows themselves: a suite that CI starts only after a build, a
// download, Docker, a browser install or a secret cannot simply run in a checkout.
import path from 'node:path';
import YAML from 'yaml';

const NAMED_TEST = /[A-Za-z0-9_./-]+\.test\.(?:[cm]?js|tsx?)\b/g;
const TEST_RUN = /\s--test\s|\bjest\b/;
const NPM_SCRIPT = /^npm run ([\w:.-]+)/;
const NODE_SCRIPT = /^node (?:-\S+ )*([\w./-]+\.[cm]?js)\b/;
const PREPARES = /\bnpm run (?:build|smoke)|\bnpm (?:pack|install|i)\b|\bnpx playwright install\b|\bdocker\b/;
const PREPARES_BY_ACTION = /download-artifact|^docker\//;
const SECRET = /\$\{\{[^}]*\bsecrets\./;
const CONTINUED_LINE = /[ \t]*[\\`]\r?\n\s*/g;

/** The commands of a step or an npm script, one per entry: lines a `\` or a backtick continues are one command. */
function commandsIn(run) {
  return run.replace(CONTINUED_LINE, ' ').split(/\r?\n|&&|\|\||;/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
}

/** The commands behind `npm run <name>`, so the suites it lists count as run by the step that calls it. */
function expand(command, npmScripts, seen = new Set()) {
  const name = NPM_SCRIPT.exec(command)?.[1];
  if (!name || !npmScripts[name] || seen.has(name)) return [command];
  return commandsIn(npmScripts[name]).flatMap((next) => expand(next, npmScripts, new Set([...seen, name])));
}

/**
 * @param {string[]} workflows the text of every workflow file
 * @param {Record<string, string>} npmScripts the "scripts" of package.json
 * @param {{ exists?: (file: string) => boolean, testsRunBy?: (script: string) => string[] }} repository whether a path
 * is a file of the repository, and the test files a script hands to Node's test runner
 * @returns {Map<string, string | null>} each test file a workflow runs: null when some job runs it in a plain checkout
 * with its packages installed, else what every job that runs it does first
 */
export function suitesInCi(workflows, npmScripts, { exists = () => false, testsRunBy = () => [] } = {}) {
  const suites = new Map();
  /** A job can check the repository out into a folder of its own, so `../tools/scripts/x.test.mjs` is scripts/x.test.mjs. */
  const suiteAt = (word) => {
    const parts = path.posix.normalize(word).split('/');
    const start = parts.findIndex((_, index) => exists(parts.slice(index).join('/')));
    return parts.slice(Math.max(start, 0)).join('/');
  };
  const add = (suite, needs) => {
    if (!suites.has(suite) || needs === null) suites.set(suite, needs);
  };
  for (const text of workflows) {
    const workflow = YAML.parse(text) ?? {};
    for (const job of Object.values(workflow.jobs ?? {})) {
      let needs = job.container || job.services ? 'CI runs it in a container' : null;
      for (const step of job.steps ?? []) {
        if (PREPARES_BY_ACTION.test(step.uses ?? '')) needs ??= `CI runs "${step.uses.split('@')[0]}" first`;
        if (typeof step.run !== 'string') continue;
        const secret = SECRET.test(JSON.stringify([workflow.env, job.env, step.env, step.run])) ? 'CI gives it a secret' : null;
        for (const command of commandsIn(step.run)) {
          for (const single of expand(command, npmScripts)) {
            const script = NODE_SCRIPT.exec(single)?.[1];
            const tests = TEST_RUN.test(single) ? [...single.matchAll(NAMED_TEST)].map(([suite]) => suiteAt(suite)) : script ? testsRunBy(path.posix.normalize(script)) : [];
            for (const suite of tests) add(suite, needs ?? secret);
            if (PREPARES.test(single)) needs ??= `CI runs "${command}" first`;
          }
          if (PREPARES.test(command)) needs ??= `CI runs "${command}" first`;
        }
      }
    }
  }
  return suites;
}

/** Why a suite must not start by itself in this checkout, or null when CI runs it in one just like it. */
export function whyNotHere(suite, ciSuites) {
  return ciSuites.has(suite) ? ciSuites.get(suite) : 'no CI job runs it, so nothing says what it needs';
}
