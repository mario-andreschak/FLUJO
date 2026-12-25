const path = require('node:path');
const { realpathSync } = require('node:fs');
const { spawn } = require('node:child_process');
const {
  assertLocalTestDependencies,
  assertSupportedTestRuntime,
} = require('./local-test-dependencies.cjs');
const EXPECTED_TEST_FILES_ENV = 'FLUJO_JEST_EXPECTED_TEST_FILES';

const root = path.resolve(__dirname, '..');

// Keep in sync with EXCLUDE_ISOLATED_SUITES_ENV in jest.testMatch.mjs. This
// file is CommonJS and runs before any ESM resolution, so it cannot import it.
const EXCLUDE_ISOLATED_SUITES_ENV = 'FLUJO_JEST_EXCLUDE_ISOLATED_SUITES';
const EXCLUDE_ISOLATED_SUITES_FLAG = '--exclude-isolated-suites';
const EXCLUDE_ENDURING_AGENTS_ENV = 'FLUJO_JEST_EXCLUDE_ENDURING_AGENTS';
const EXCLUDE_ENDURING_AGENTS_FLAG = '--exclude-enduring-agents';

function jestArgsFromNpm(argv, env) {
  const args = [...argv];
  const hasRunInBand = args.some((arg) => arg === '--runInBand' || arg === '--run-in-band');

  // When npm is invoked through npm.ps1, PowerShell consumes the standalone
  // `--` separator. npm then exposes the unknown Jest option as config instead
  // of forwarding it. Preserve the runner's serial-test contract on Windows.
  if (!hasRunInBand && /^(?:1|true|yes|on)$/i.test(env.npm_config_runinband ?? '')) {
    args.unshift('--runInBand');
  }
  return args;
}

/**
 * Split runner-only flags out of the argv before Jest sees them (issue #457).
 *
 * `--exclude-isolated-suites` drops the child-process suites from the run.
 * It is expressed as an environment variable for jest.config.mjs because npm
 * scripts cannot portably set one inline on Windows, and as a flag here so the
 * package.json script stays readable.
 */
function partitionRunnerFlags(argv) {
  const jestArgs = [];
  const env = {};
  for (const arg of argv) {
    if (arg === EXCLUDE_ENDURING_AGENTS_FLAG) {
      env[EXCLUDE_ENDURING_AGENTS_ENV] = '1';
      continue;
    }
    if (arg === EXCLUDE_ISOLATED_SUITES_FLAG) {
      env[EXCLUDE_ISOLATED_SUITES_ENV] = '1';
      continue;
    }
    jestArgs.push(arg);
  }
  return { jestArgs, env };
}

function withoutForeignNodeModuleBins(value, localBin) {
  const entries = (value ?? '').split(path.delimiter).filter(Boolean);
  return [
    localBin,
    ...entries.filter((entry) => {
      const normalized = path.resolve(entry);
      if (normalized === localBin) return false;
      return !/[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(normalized);
    }),
  ].join(path.delimiter);
}

function canonicalTestPath(file) {
  const absolute = path.resolve(file);
  try { return realpathSync.native(absolute); } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    // A missing selected file still belongs in the execution contract. Resolve
    // its nearest existing parent so aliases cannot hide an omitted suite.
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute : path.join(canonicalTestPath(parent), path.basename(absolute));
  }
}

function selectionContract(argv, rootDir) {
  if (argv.some((arg) => /^--pass(?:WithNoTests|-with-no-tests)(?:=|$)/.test(arg))) {
    throw new Error('The local runner refuses --passWithNoTests; zero execution must fail.');
  }
  const diagnostic = argv.some((arg) => ['--listTests', '--showConfig', '--help', '-h', '--version', '-v'].includes(arg));
  if (diagnostic) return { args: argv, expectedFiles: [] };
  const expectedFiles = [];
  const args = argv.map((arg) => {
    if (arg.startsWith('-') || !/\.test\.(?:[cm]?[jt]s|[jt]sx)$/.test(arg) || /[*?{}()|^$]/.test(arg)) return arg;
    const file = canonicalTestPath(path.resolve(rootDir, arg));
    expectedFiles.push(file);
    // Jest also treats positional paths as patterns. POSIX separators retain
    // the separator before dotted directories on Windows.
    return file.replaceAll('\\', '/');
  });
  const reporter = __filename;
  const hasReporter = argv.some((arg) => arg === '--reporters' || arg.startsWith('--reporters='));
  return {
    args: [...args, ...(hasReporter ? [] : ['--reporters=default']), `--reporters=${reporter}`],
    expectedFiles: [...new Set(expectedFiles)],
  };
}

const testIdentity = (file) => {
  const absolute = canonicalTestPath(file);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
};

function assertTestExecution(results, expectedFiles = []) {
  if (!results || !(results.numPassedTests + results.numFailedTests > 0)) {
    throw new Error('Local Jest completed no test assertions; refusing zero-execution success.');
  }
  for (const file of expectedFiles) {
    const matches = results.testResults?.filter((result) => testIdentity(result.testFilePath) === testIdentity(file)) ?? [];
    if (matches.length !== 1) throw new Error(`Explicitly selected suite did not run exactly once: ${file}`);
    if (!(matches[0].numPassingTests + matches[0].numFailingTests > 0)) {
      throw new Error(`Explicitly selected suite completed no assertions: ${file}`);
    }
  }
}

class SelectionReporter {
  constructor() {
    this.error = undefined;
  }

  onRunComplete(_contexts, results) {
    // Read only now: with --shard the sequencer has narrowed the list to the suites of this part.
    const expectedFiles = JSON.parse(process.env[EXPECTED_TEST_FILES_ENV] || '[]');
    try { assertTestExecution(results, expectedFiles); } catch (error) {
      this.error = error;
      process.stderr.write(`Local Jest selection refused: ${error.message}\n`);
    }
  }

  getLastError() { return this.error; }
}

async function main() {
  let dependencies;
  try {
    assertSupportedTestRuntime();
    dependencies = assertLocalTestDependencies(root);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
  const localBin = path.join(dependencies.nodeModules, '.bin');
  const { jestArgs, env: runnerEnv } = partitionRunnerFlags(
    jestArgsFromNpm(process.argv.slice(2), process.env),
  );
  let selection;
  try { selection = selectionContract(jestArgs, root); } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
    return;
  }
  const { serverNodeArgs } = await import('./launch-next.mjs');
  const child = spawn(process.execPath, [
    // Tests keep async context the way the FLUJO server does; Jest hands these arguments on to its workers.
    ...serverNodeArgs(),
    dependencies.jestBin,
    ...selection.args,
  ], {
    cwd: root,
    env: {
      ...process.env,
      ...runnerEnv,
      // Jest preserves an existing NODE_ENV. A production app launching this
      // runner must still load React's test runtime and Next's test defaults.
      NODE_ENV: 'test',
      [EXPECTED_TEST_FILES_ENV]: JSON.stringify(selection.expectedFiles),
      // Do not let a caller-provided NODE_PATH or npm-injected ancestor .bin
      // directory reintroduce the dependency leak this wrapper is preventing.
      NODE_PATH: '',
      PATH: withoutForeignNodeModuleBins(process.env.PATH, localBin),
    },
    stdio: 'inherit',
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal));
  }

  child.on('error', (error) => {
    process.stderr.write(`Could not launch the local Jest binary: ${error.message}\n`);
    process.exitCode = 1;
  });

  child.on('exit', (code, signal) => {
    if (signal) {
      process.stderr.write(`Local Jest exited after signal ${signal}.\n`);
      process.exitCode = 1;
      return;
    }
    process.exitCode = code ?? 1;
  });
}

// Jest loads this same already-shipped file as a reporter. Named helper APIs
// remain available to existing callers, without adding a package dependency.
module.exports = SelectionReporter;
Object.assign(module.exports, {
  EXPECTED_TEST_FILES_ENV,
  EXCLUDE_ISOLATED_SUITES_ENV,
  EXCLUDE_ISOLATED_SUITES_FLAG,
  EXCLUDE_ENDURING_AGENTS_ENV,
  EXCLUDE_ENDURING_AGENTS_FLAG,
  jestArgsFromNpm,
  main,
  partitionRunnerFlags,
  selectionContract,
  canonicalTestPath,
  testIdentity,
  withoutForeignNodeModuleBins,
  assertTestExecution,
});

if (require.main === module) void main();
