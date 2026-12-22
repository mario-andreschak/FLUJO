// How CI runs each test file that a workflow names, read from the workflows themselves: a suite that CI starts only
// after a build, a download, Docker, a browser install or a secret cannot simply run in a checkout.
import YAML from 'yaml';

const NAMED_TEST = /[A-Za-z0-9_./-]+\.test\.(?:[cm]?js|tsx?)\b/g;
const TEST_RUN = /\s--test\s|\bjest\b/;
const NPM_SCRIPT = /^npm run ([\w:.-]+)/;
const PREPARES = /\bnpm run (?:build|smoke)|\bnpm (?:pack|install|i)\b|\bnpx playwright install\b|\bdocker\b/;
const PREPARES_BY_ACTION = /download-artifact|^docker\//;
const SECRET = /\$\{\{[^}]*\bsecrets\./;

/** The command behind `npm run <name>`, so the suites it lists count as run by the step that calls it. */
function expand(command, npmScripts) {
  let current = command;
  for (let depth = 0; depth < 5; depth += 1) {
    const name = NPM_SCRIPT.exec(current)?.[1];
    if (!name || !npmScripts[name]) break;
    current = npmScripts[name];
  }
  return current;
}

function stepCommands(run) {
  return run.split(/\r?\n|&&/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
}

/**
 * @param {string[]} workflows the text of every workflow file
 * @param {Record<string, string>} npmScripts the "scripts" of package.json
 * @returns {Map<string, string | null>} each test file a workflow runs: null when some job runs it in a plain checkout
 * with its packages installed, else what every job that runs it does first
 */
export function suitesInCi(workflows, npmScripts) {
  const suites = new Map();
  const add = (suite, needs) => {
    if (!suites.has(suite) || needs === null) suites.set(suite, needs);
  };
  for (const text of workflows) {
    for (const job of Object.values(YAML.parse(text)?.jobs ?? {})) {
      let needs = job.container || job.services ? 'CI runs it in a container' : null;
      for (const step of job.steps ?? []) {
        if (PREPARES_BY_ACTION.test(step.uses ?? '')) needs ??= `CI runs "${step.uses.split('@')[0]}" first`;
        if (typeof step.run !== 'string') continue;
        const secret = SECRET.test(JSON.stringify([job.env, step.env])) ? 'CI gives it a secret' : null;
        for (const command of stepCommands(step.run)) {
          const expanded = expand(command, npmScripts);
          if (TEST_RUN.test(expanded)) for (const [suite] of expanded.matchAll(NAMED_TEST)) add(suite.replace(/^\.\//, ''), needs ?? secret);
          if (PREPARES.test(command) || PREPARES.test(expanded)) needs ??= `CI runs "${command}" first`;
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
