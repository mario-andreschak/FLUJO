import { BROWSER_PARTS } from '../e2e/browserParts.mjs';
import { assertClosedPullRequestsEndTheirChecks, assertRequiredCheckWorkflow } from './required-check-workflow.mjs';
import { FULL_JOB_IDS, FULL_CHECK_NAMES as REQUIRED_CHECK_NAMES, GATED_JOB_IDS, REQUIRED_CHECK_NAMES as MAIN_CHECK_NAMES, TEST_STAGES_IN_PARTS } from './verification-contract.mjs';
import { CI_NODE_PROFILES } from './verify-ci-node.mjs';
import { assertScannerWorkflowContract } from './scanner-workflow-contract.mjs';
import { assertTestParts, isJoiningJob, isPartRun, partSteps } from './test-parts-contract.mjs';

const APPLICATION_CHANGED = "steps.application-change.outputs.changed == 'true'";
const isApplicationSelection = (file, id, condition) => file === 'verify.yml' && id === 'production-build' && condition === APPLICATION_CHANGED;

const VERIFICATION_MATRIX_RUNNER = "${{ matrix.os == 'ubuntu-latest' && 'ubuntu-24.04' || matrix.os }}";

const MATRIX_NODE = '${{ matrix.node }}';
const EACH_SYSTEM = Object.freeze({ os: ['ubuntu-latest', 'windows-latest'] });
/**
 * The broad run's production qualification jobs and the Node each selects: the build's
 * runtime to install, then (for the artifact smoke) each supported runtime to check on.
 */
const QUALIFICATION_RUNTIMES = Object.freeze({
  'mcp-artifact-smoke': [CI_NODE_PROFILES.current24, MATRIX_NODE],
  'npm-package-acceptance': [CI_NODE_PROFILES.current24],
  'operator-runbook': [CI_NODE_PROFILES.current24],
  'antigravity-consumer': [CI_NODE_PROFILES.current24],
});
export const PRODUCTION_QUALIFICATION_JOB_IDS = Object.freeze(Object.keys(QUALIFICATION_RUNTIMES));
export const PRODUCTION_BUILD_ARTIFACT = 'production-build-${{ matrix.os }}-${{ github.sha }}-${{ github.run_id }}';
const PRODUCTION_BUILD_PATHS = Object.freeze(['.next/', '!.next/cache/', 'mcp-servers/*/dist/']);
const DAYS_TO_RUN_FAILED_JOBS_AGAIN = 7;
const CLOSED_CHECKS_WORKFLOW = 'end-closed-pull-request-checks.yml';
const QUALIFICATION_IF = '${{ !cancelled() }}';
/** The suites run on the Node that FLUJO ships: a standstill that came only there was found by hand. */
const SHIPPED_NODE_JOB_IDS = Object.freeze([...Object.values(TEST_STAGES_IN_PARTS).map(({ job }) => job), 'windows-programs-and-files']);
const isQualificationJob = (file, id, job) => file === 'verify.yml' && PRODUCTION_QUALIFICATION_JOB_IDS.includes(id) && job?.if === QUALIFICATION_IF;
const SMOKE_COMMAND = 'set -euo pipefail\nnpm run smoke:mcp-artifacts\n';
const WINDOWS_MCP_CHECKS = Object.freeze(['node --test mcp-servers/browser/scripts/install-browser.test.mjs', 'npm run test:mcp-process-boundary',
  'node scripts/security/windows-private-authority-source-control.cjs']);
const SUPPORTED_NODES = Object.freeze([...new Set(Object.values(CI_NODE_PROFILES))].slice(1));
/** Main's build job checks both supported Nodes at the same time; the broad run has a job for each. */
const SMOKE_EACH_NODE = `npm run smoke:mcp-artifacts:each-node -- ${SUPPORTED_NODES.join(' ')}`;
const SMOKE_EACH_NODE_COMMAND = `set -euo pipefail\n${SMOKE_EACH_NODE}\n`;
const ANTIGRAVITY_CONSUMER = 'node --test scripts/antigravity-cli-consumer.test.mjs';

/** Jobs only the manual broad qualification runs; its verification gate needs them too. */
const BROAD_ONLY_JOB_IDS = Object.freeze([...PRODUCTION_QUALIFICATION_JOB_IDS, 'desktop-systems', 'installed-windows-acceptance', 'image-acceptance', 'system-key-store-linux', 'contributor-guide', 'first-use-journey', 'feature-steps', 'browser-checks', 'scripted-pilot', 'chat-burst-load', 'build-on-node-22', 'tests-on-node-22']);

const LINUX_BUILD = { on: 'ubuntu-24.04', artifact: PRODUCTION_BUILD_ARTIFACT.replace('${{ matrix.os }}', 'ubuntu-latest') };
const BUILD_OF_EACH_SYSTEM = { on: VERIFICATION_MATRIX_RUNNER, artifact: PRODUCTION_BUILD_ARTIFACT };
/**
 * The step after which a browser or load check has the production build this run already made (assertProductionQualificationJobs
 * checks that it is kept whole), or -1 when the job does not take exactly that build. It waits for the build job, still
 * runs when only the other system's build failed, installs once, unpacks the build of its own system over its own
 * checkout and never builds by itself, so every check says something about the same build.
 */
function sharedBuildAt(job, { on, artifact }) {
  const steps = job?.steps ?? [];
  const lines = steps.flatMap(step => (step.run ?? '').split('\n'));
  const downloads = steps.filter(step => step.uses?.startsWith('actions/download-artifact@'));
  const install = steps.findIndex(step => step.run === 'npm ci --include=dev');
  const unpack = steps.indexOf(downloads[0]);
  const taken = job && job['runs-on'] === on && [job.needs].flat().join() === 'production-build' && job.if === QUALIFICATION_IF && !job['continue-on-error']
    && downloads.length === 1 && JSON.stringify(downloads[0].with) === JSON.stringify({ name: artifact })
    && downloads[0].if === undefined && !downloads[0]['continue-on-error'] && install >= 0 && unpack > install
    && !lines.some(line => /\bnpm run build\b|\bnext build\b/.test(line));
  return taken ? unpack : -1;
}
const TAKES_THE_BUILD = `on the production build of the same run (needs: production-build, if: ${QUALIFICATION_IF}, unpacked after npm ci, never built again)`;
/** A journey that follows a red one still runs, so one full check shows every red journey and not only the first; the job stays red. */
const AFTER_A_RED_ONE = "${{ !cancelled() && steps.build.outcome == 'success' }}";
const optional = (step) => step['continue-on-error'] || ![undefined, AFTER_A_RED_ONE].includes(step.if);
const JOURNEY_DESKTOP = 'npm run journey:first-use';
const JOURNEY_PHONE = 'npm run journey:first-use -- --viewport 390x844';
const BIG_APP = 'npx playwright test --config=playwright.features-first-use.config.mjs';
const BROWSER_CHECKS = 'npx playwright test --config=playwright.features.config.mjs --project=${{ matrix.screen }}';
/** The screens of playwright.features.config.mjs. */
export const BROWSER_SCREENS = ['desktop', '360px'];
/** Its projects for other kinds of browsers. They only have files of the part "pages". */
export const OTHER_BROWSERS = ['firefox', 'webkit'];
const THE_BROWSER = "npx playwright install --with-deps ${{ matrix.browser || 'chromium' }}";
const FRONT_DOOR = 'npm run journey:front-door';
const TOOL_RESULT_LIMIT = 'npm run check:tool-result-limit';
const FEATURE_STEPS = 'npm run journey:feature-steps';
const MULTI_USER = 'npm run journey:multi-user';
const PERSONA_PROGRAMS = 'node --test scripts/persona-browser-acceptance/environment.test.mjs scripts/persona-goal-acceptance/terminal-fixture.test.mjs';
const DRIVE_HOME = '${{ runner.temp }}/flujo-drive';
const TOOL_APPROVAL = 'npm run journey:tool-approval';
const FILES_COME_BACK = 'npm run journey:files';

/**
 * The first-use journey (#572) walks the production build of the run on desktop and
 * phone screens, then reaches every tool of a 128-tool app on that build, with
 * nothing optional, and keeps its evidence even when it fails.
 * On the same build, an app view must show in a chat opened through a signed-in
 * front door (#1336), the tool result size limit is checked in the browser (#1226),
 * and so is when a chat asks before a tool runs (#1284), which replaced eleven steps a person
 * used to click through, and that what an AI did to a folder comes back.
 */
export function assertFirstUseJourneyJob(workflow) {
  const job = workflow?.jobs?.['first-use-journey'];
  const steps = job?.steps ?? [];
  const at = (run) => steps.findIndex(step => step.run === run);
  const [browser, desktop, phone, bigApp, frontDoor] = ['timeout 300 npx playwright install --with-deps chromium || npx playwright install --with-deps chromium',
    JOURNEY_DESKTOP, JOURNEY_PHONE, BIG_APP, FRONT_DOOR].map(at);
  const build = sharedBuildAt(job, LINUX_BUILD);
  const evidence = steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  const kept = (evidence?.with?.path ?? '').split('\n').map(line => line.trim());
  if (build < 0 || job.strategy || browser < 0 || browser > build || steps[build].id !== 'build' || [desktop, phone, bigApp].some(index => index <= build)
      || steps[bigApp].env?.FEATURE_BROWSER_APP_DIR !== '${{ github.workspace }}'
      || steps.some((step, index) => step.run && (index < build ? step.if !== undefined || step['continue-on-error'] : optional(step)))
      || evidence?.if !== 'always()' || !kept.some(line => line.endsWith('/flujo-drive/evidence/first-journey/'))
      || !kept.includes('feature-first-use-artifacts/')) {
    throw new Error(`The broad qualification must walk the first-use journey on desktop and phone ${TAKES_THE_BUILD}, `
      + 'and reach every tool of the 128-tool app on that build, with nothing optional, '
      + 'and keep its screenshots and reports even when it fails.');
  }
  if (frontDoor <= build || !kept.some(line => line.endsWith('/flujo-drive/evidence/front-door/'))) {
    throw new Error('The broad qualification must show an app view in a chat through a signed-in front door '
      + `(${FRONT_DOOR}) after the production build, with nothing optional, and keep its screenshots and report even when it fails.`);
  }
  if (at(TOOL_RESULT_LIMIT) <= build || !kept.some(line => line.endsWith('/flujo-drive/evidence/tool-result-limit/'))) {
    throw new Error('The broad qualification must check the tool result size limit in the browser '
      + `(${TOOL_RESULT_LIMIT}) after the production build, with nothing optional, and keep its screenshots and report even when it fails.`);
  }
  if (at(TOOL_APPROVAL) <= build || !kept.some(line => line.endsWith('/flujo-drive/evidence/tool-approval-journey/'))) {
    throw new Error('The broad qualification must check tool approvals in the browser '
      + `(${TOOL_APPROVAL}) after the production build, with nothing optional, and keep its screenshots and report even when it fails. `
      + 'Add the step to the first-use journey job instead of checking approvals by hand.');
  }
  if (at(FILES_COME_BACK) <= build || !kept.some(line => line.endsWith('/flujo-drive/evidence/files-journey/'))) {
    throw new Error('The broad qualification must bring back what an AI did to a folder in the browser '
      + `(${FILES_COME_BACK}) after the production build, with nothing optional, and keep its screenshots and report even when it fails.`);
  }
}

/**
 * The click-through checks a person used to run by hand (#1230, #1231, #1389, #574, #575): every feature map step file,
 * and two people in two browsers. They run beside the first-use journey, on the same build. The exact commands keep them
 * unfiltered.
 */
export function assertFeatureStepsJob(workflow) {
  const job = workflow?.jobs?.['feature-steps'];
  const steps = job?.steps ?? [];
  const at = (run) => steps.findIndex(step => step.run === run);
  const build = sharedBuildAt(job, LINUX_BUILD);
  const browser = at('timeout 300 npx playwright install --with-deps chromium || npx playwright install --with-deps chromium');
  const checks = [FEATURE_STEPS, MULTI_USER].map(at);
  const evidence = steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  const kept = (evidence?.with?.path ?? '').split('\n').map(line => line.trim());
  if (build < 0 || job.strategy || browser < 0 || browser > build || steps[build].id !== 'build'
      || at(PERSONA_PROGRAMS) <= build || checks.some(index => index <= build || steps[index].env?.FLUJO_DRIVE_HOME !== DRIVE_HOME)
      || steps.some((step, index) => step.run && (index < build ? step.if !== undefined || step['continue-on-error'] : optional(step)))
      || evidence?.if !== 'always()' || evidence.with['if-no-files-found'] !== 'error'
      || !['feature-steps', 'multi-user'].every(folder => kept.some(line => line.endsWith(`/flujo-drive/evidence/${folder}/`)))) {
    throw new Error(`The broad qualification must run every feature map step file (\`${FEATURE_STEPS}\`), the two-person `
      + `journey (\`${MULTI_USER}\`) and the tests of the Persona programs (\`${PERSONA_PROGRAMS}\`) ${TAKES_THE_BUILD}, unfiltered and with nothing optional, with FLUJO_DRIVE_HOME set to `
      + `${DRIVE_HOME}, and keep their screenshots and reports even when they fail.`);
  }
}

/**
 * Every browser check in e2e/features, on the same build, one job for each screen and part (e2e/browserParts.mjs). One after
 * the other, and later in two halves by the number of tests, they were the longest part of the full check.
 */
export function assertBrowserChecksJob(workflow) {
  const job = workflow?.jobs?.['browser-checks'];
  const steps = job?.steps ?? [];
  const at = (run) => steps.findIndex(step => step.run === run);
  const build = sharedBuildAt(job, LINUX_BUILD);
  const [browser, checks] = [`timeout 300 ${THE_BROWSER} || ${THE_BROWSER}`, BROWSER_CHECKS].map(at);
  const evidence = steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  const kept = (evidence?.with?.path ?? '').split('\n').map(line => line.trim());
  const matrix = { screen: BROWSER_SCREENS, part: Object.keys(BROWSER_PARTS), include: OTHER_BROWSERS.map(browser => ({ screen: browser, part: 'pages', browser })) };
  if (build < 0 || JSON.stringify(job.strategy) !== JSON.stringify({ 'fail-fast': false, matrix })
      || browser < 0 || browser > build || steps[build].id !== 'build' || checks <= build
      || steps[checks].env?.FEATURE_BROWSER_APP_DIR !== '${{ github.workspace }}' || steps[checks].env.FEATURE_BROWSER_PART !== '${{ matrix.part }}'
      || steps.some((step, index) => step.run && (index < build ? step.if !== undefined || step['continue-on-error'] : optional(step)))
      || evidence?.if !== 'always()' || evidence.with['if-no-files-found'] !== 'error'
      || !['test-results/features/', 'feature-browser-artifacts/'].every(folder => kept.includes(folder))) {
    throw new Error(`The broad qualification must run every browser check (\`${BROWSER_CHECKS}\`) on each screen (${BROWSER_SCREENS.join(', ')}) in the parts ${Object.keys(BROWSER_PARTS).join(', ')}, and the pages in ${OTHER_BROWSERS.join(' and ')} `
      + `${TAKES_THE_BUILD}, unfiltered and with nothing optional, and keep their screenshots and reports even when they fail.`);
  }
}

/**
 * The full check runs its macOS rows on main and on a release tag, so a release is cut only from a commit that passed on
 * a Mac too. A run on a branch leaves them out: GitHub has few Macs. Spelled exactly the way verify-full.yml writes it.
 */
export const macRowsMatrix = (withMac) => {
  const onBranches = withMac.filter(os => !os.startsWith('macos'));
  return `\${{ fromJSON((github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/tags/v')) && '${JSON.stringify(withMac)}' || '${JSON.stringify(onBranches)}') }}`;
};
const MAC_AND_WINDOWS = macRowsMatrix(['macos-latest', 'windows-latest']);
/** The guide says the same for every Mac, and GitHub often has none with an Apple chip free (#1852). */
const LINUX_AND_MAC = macRowsMatrix(['ubuntu-latest', 'macos-15-intel']);

const ANTIGRAVITY_SUITE = 'node scripts/run-local-jest.cjs --ci --selectProjects node --runInBand --runTestsByPath __tests__/model/antigravityCliIntegration.test.ts';
const CLAUDE_CODE_SUITES = 'node scripts/run-local-jest.cjs --ci --selectProjects node --runInBand --runTestsByPath __tests__/model/claudeCodeStandIn.test.ts __tests__/chat/claudeFlowStandIn.test.ts';
const SYSTEM_KEY_CHECK = 'node scripts/check-system-key-store.mjs';
const AFTER_A_FAILED_SUITE = '${{ !cancelled() }}';

/**
 * One Mac and one Windows machine run every suite that needs such a system, so a full check waits for few Macs (#1852):
 * - the official Antigravity CLI against the local stand-in model. It is the release in agy-checked-release.json: a job
 *   that names another one, or installs Google's newest, would turn red on the day Google releases it;
 * - the bundled Claude Code against the local stand-in of Anthropic's service (#1092, #1096, #756);
 * - FLUJO's system key against Windows data protection and the macOS Keychain (#1443), never proven by a person.
 * Linux runs them in the main test jobs and in system-key-store-linux.
 */
export function assertDesktopSystemsJob(workflow) {
  const job = workflow?.jobs?.['desktop-systems'];
  const matrix = job?.strategy?.matrix;
  const steps = job?.steps ?? [];
  const install = steps.findIndex(step => step.run === 'npm ci --include=dev');
  if (!job || job.name !== 'Desktop systems (${{ matrix.os }})' || job['runs-on'] !== '${{ matrix.os }}'
      || job.if !== undefined || job['continue-on-error'] || job.env !== undefined || job.strategy['fail-fast'] !== false
      || Object.keys(matrix ?? {}).join() !== 'os' || matrix.os !== MAC_AND_WINDOWS || install < 0
      || steps.some((step, index) => step['continue-on-error'] || (step.if !== undefined && (index <= install || step.if !== AFTER_A_FAILED_SUITE)))) {
    throw new Error('The broad qualification must run one "Desktop systems" job on macOS and one on Windows, with nothing optional.');
  }
  for (const [what, run] of [
    ['run the official Antigravity CLI suite', ANTIGRAVITY_SUITE],
    ['run the bundled Claude Code suites', CLAUDE_CODE_SUITES],
    ['prove the system key against the real key store', SYSTEM_KEY_CHECK],
  ]) {
    const suite = steps.findIndex(step => step.run === run);
    if (suite <= install || steps[suite].env !== undefined) {
      throw new Error(`The broad qualification must ${what} on macOS and Windows after npm ci, unfiltered and with no settings of its own: "${run}".`);
    }
  }
  if (JSON.stringify([workflow.env, job]).includes('FLUJO_TEST_AGY')) {
    throw new Error('The broad qualification must run the official Antigravity CLI suite with the checked release.');
  }
}

const GUIDE_WALKTHROUGH = 'node scripts/contributor-guide.mjs --report "${{ runner.temp }}/contributor-guide"';
const GUIDE_REPORT = '${{ runner.temp }}/contributor-guide/';

/**
 * A machine follows the contributor guide on Linux and macOS (#1441): a full-history checkout, the
 * verified Node runtime, the walkthrough with no extra settings and nothing optional, and its
 * report and logs kept even when a step fails.
 */
export function assertContributorGuideJob(workflow) {
  const job = workflow?.jobs?.['contributor-guide'];
  const matrix = job?.strategy?.matrix;
  const steps = job?.steps ?? [];
  const checkout = steps.find(step => step.uses?.startsWith('actions/checkout@'));
  const guard = steps.findIndex(step => step.run === `node scripts/verify-ci-node.mjs ${CI_NODE_PROFILES.current22} --record`);
  const walk = steps.findIndex(step => step.run === GUIDE_WALKTHROUGH);
  const keep = steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@'));
  if (!job || job.name !== 'Contributor guide (${{ matrix.os }})' || job['runs-on'] !== '${{ matrix.os }}'
      || job.if !== undefined || job['continue-on-error'] || job.env !== undefined || job.strategy?.['fail-fast'] !== false
      || Object.keys(matrix ?? {}).join() !== 'os' || matrix.os !== LINUX_AND_MAC
      || checkout?.with?.['fetch-depth'] !== 0 || guard < 0 || walk <= guard || keep <= walk || steps[walk].env !== undefined
      || steps[keep].if !== 'always()' || steps[keep].with?.path !== GUIDE_REPORT || steps[keep].with['if-no-files-found'] !== 'error'
      || steps.some(step => step['continue-on-error'] || (step.if !== undefined && step !== steps[keep]))) {
    throw new Error('The broad qualification must follow the contributor guide on Linux and macOS: a full-history checkout, '
      + `the verified Node runtime, \`${GUIDE_WALKTHROUGH}\` with no extra settings and nothing optional, `
      + 'and its report kept even when a step fails.');
  }
}

/** Jobs that must run on one exact non-Linux image, with the reason. */
const NON_LINUX_VERIFICATION_JOBS = Object.freeze({
  'installed-windows-acceptance': ['windows-latest', 'Installs this revision with the real flujo-setup.exe, which only runs on Windows (#570).'],
  'windows-programs-and-files': ['windows-latest', 'Runs the tests about programs, files and locks, which behave differently on Windows.'],
});

const LINUX_KEYRING_INSTALL = 'sudo apt-get update\nsudo apt-get install -y --no-install-recommends gnome-keyring libsecret-tools dbus\n';

/**
 * FLUJO's system key (#1443) is proven on Linux with a throwaway keyring and the locked, no-service and no-session
 * fallbacks. The check script picks the situations itself; the job only installs what it needs and runs it.
 */
export function assertLinuxKeyringJob(workflow) {
  const job = workflow?.jobs?.['system-key-store-linux'];
  const steps = job?.steps ?? [];
  const [install, keyring, check] = ['npm ci --include=dev', LINUX_KEYRING_INSTALL, SYSTEM_KEY_CHECK].map(run => steps.findIndex(step => step.run === run));
  if (!job || job.name !== 'System key store (Linux keyring)' || job['runs-on'] !== 'ubuntu-24.04' || job.strategy !== undefined
      || job.if !== undefined || job['continue-on-error'] || job.env !== undefined
      || install < 0 || keyring < 0 || check <= install || check <= keyring || steps[check].env !== undefined
      || steps.some(step => step.if !== undefined || step['continue-on-error'])) {
    throw new Error('The broad qualification must prove the system key against the real key store on Linux: '
      + `run "${SYSTEM_KEY_CHECK}" after npm ci and after installing the keyring, with no conditions, `
      + 'no tolerated failures and no environment that changes what it checks.');
  }
}

const PILOT_RUN = 'npm run pilot:scripted -- --mode start --out "$RUNNER_TEMP/scripted-pilot"';
const PILOT_EVIDENCE = '${{ runner.temp }}/scripted-pilot/';

/**
 * The pilot that replaced people (#577): scripted first-time users on the production build of the run, on
 * Linux and Windows, with nothing optional, and its result and evidence kept even when it fails.
 */
export function assertScriptedPilotJob(workflow) {
  const job = workflow?.jobs?.['scripted-pilot'];
  const steps = job?.steps ?? [];
  const [browser, pilot] = ['npx playwright install --with-deps chromium', PILOT_RUN].map(command => steps.findIndex(step => step.run === command));
  const build = sharedBuildAt(job, BUILD_OF_EACH_SYSTEM);
  const upload = steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@'));
  const kept = steps[upload];
  const afterPilot = steps.slice(pilot + 1);
  if (build < 0 || job.name !== 'Scripted pilot (${{ matrix.os }})' || job.strategy?.['fail-fast'] !== false
      || Object.keys(job.strategy?.matrix ?? {}).join() !== 'os'
      || JSON.stringify(job.strategy.matrix.os) !== JSON.stringify(['ubuntu-latest', 'windows-latest'])
      || browser < 0 || pilot <= build || pilot <= browser
      || steps.some(step => step['continue-on-error'])
      || steps.slice(0, pilot + 1).some(step => step.if !== undefined)
      || afterPilot.some(step => step.if !== 'always()')
      || upload <= pilot || kept.with?.path !== PILOT_EVIDENCE || kept.with['if-no-files-found'] !== 'error') {
    throw new Error(`The broad qualification must run the scripted pilot (npm run pilot:scripted) on Linux and Windows ${TAKES_THE_BUILD}, with nothing optional, and keep its result even when it fails.`);
  }
}

const CHAT_BURST = 'node scripts/chat-burst-load-test.mjs';
/** The load test runs, in this order, exactly as written: its pass rules live in the script, not here. */
export const CHAT_BURST_RUNS = Object.freeze([
  `${CHAT_BURST} --parallel 300 --mode stream --out "$RUNNER_TEMP/chat-burst/stream-300.json"`,
  `${CHAT_BURST} --parallel 300 --mode json --out "$RUNNER_TEMP/chat-burst/json-300.json"`,
  `${CHAT_BURST} --parallel 50 --mode json --out "$RUNNER_TEMP/chat-burst/json-50.json"`,
  `${CHAT_BURST} --parallel 300 --mode stream --cold-start --out "$RUNNER_TEMP/chat-burst/cold-start-300.json"`,
]);
const CHAT_BURST_RESULTS = '${{ runner.temp }}/chat-burst/';

/**
 * Issue #757 is rerun without anyone (docs/performance/chat-burst-load-test.md): 300 parallel
 * chats, streamed and plain, 50 plain, and 300 while FLUJO is starting, on the production
 * build of the run with a local stand-in model and nothing optional. Each run fails on a lost or refused
 * request or a slow first model call; the results are kept even when a run fails.
 */
export function assertChatBurstLoadJob(workflow) {
  const job = workflow?.jobs?.['chat-burst-load'];
  const steps = job?.steps ?? [];
  const order = [sharedBuildAt(job, LINUX_BUILD), ...CHAT_BURST_RUNS.map(command => steps.findIndex(step => step.run === command))];
  const keep = steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@'));
  const runs = steps.filter(step => step.run?.includes(CHAT_BURST));
  if (order[0] < 0 || job.name !== 'Chat burst load test' || job.strategy !== undefined || job.env !== undefined
      || order.some((index, position) => index < 0 || (position > 0 && index <= order[position - 1]))
      || runs.length !== CHAT_BURST_RUNS.length || runs.some(step => step.shell !== 'bash' || step.env !== undefined)
      || steps.some(step => step['continue-on-error'] || (step.if !== undefined && step !== steps[keep]))
      || keep <= order.at(-1) || steps[keep].if !== 'always()' || steps[keep].with?.path !== CHAT_BURST_RESULTS
      || steps[keep].with['if-no-files-found'] !== 'error') {
    throw new Error(`The broad qualification must rerun the #757 chat burst load test ${TAKES_THE_BUILD}: `
      + `run ${CHAT_BURST_RUNS.map(run => `"${run}"`).join(', then ')} `
      + `in bash with no extra settings and nothing optional, and keep ${CHAT_BURST_RESULTS} even when a run fails.`);
  }
}

const BUILD_ON_NODE_22 = Object.freeze(['npm ci --include=dev', 'npm run build', `${CHAT_BURST} --parallel 1`]);

/**
 * package.json promises Node 22 too, and people build FLUJO on their own Node (scripts/install.sh, an updated Git copy).
 * Every other job takes a build made on Node 24, so this one builds on Node 22, on Linux and Windows, and starts it.
 */
export function assertBuildOnNode22Job(workflow) {
  const job = workflow?.jobs?.['build-on-node-22'];
  const steps = job?.steps ?? [];
  const setups = steps.filter(step => step.uses?.startsWith('actions/setup-node@'));
  const commands = steps.flatMap(step => step.run ? [step.run] : []);
  const expected = [`node scripts/verify-ci-node.mjs ${CI_NODE_PROFILES.current22} --record`, ...BUILD_ON_NODE_22];
  if (!job || job.name !== 'Build on Node 22 (${{ matrix.os }})' || job['runs-on'] !== VERIFICATION_MATRIX_RUNNER
      || job.needs !== undefined || job.if !== undefined || job['continue-on-error'] || job.env !== undefined
      || job.strategy?.['fail-fast'] !== false || JSON.stringify(job.strategy.matrix) !== JSON.stringify(EACH_SYSTEM)
      || setups.length !== 1 || setups[0].with?.['node-version'] !== CI_NODE_PROFILES.current22
      || JSON.stringify(commands) !== JSON.stringify(expected)
      || steps.some(step => step.if !== undefined || step['continue-on-error'] || step.env !== undefined)) {
    throw new Error(`The broad qualification must build FLUJO on Node ${CI_NODE_PROFILES.current22} on Linux and Windows and start that build, waiting for no other job and `
      + `with nothing optional: job build-on-node-22 runs exactly ${expected.map(command => `"${command}"`).join(', then ')}. No other check builds on Node 22, but people do.`);
  }
}

const isUpload = step => step.uses?.startsWith('actions/upload-artifact@');

/**
 * The suites run on the Node that FLUJO ships. People bring an older one too, so the full check runs the same suites, step
 * for step, on the oldest Node that package.json promises: on each machine a part of the main ones, then one of the
 * process-boundary ones, which take two minutes and may have no neighbor.
 */
export function assertTestsOnNode22Job(workflow) {
  const { job: partId, parts } = TEST_STAGES_IN_PARTS.test;
  const part = workflow?.jobs?.[partId];
  const job = workflow?.jobs?.['tests-on-node-22'];
  const isolated = partSteps('test-isolated', parts);
  const sameSteps = JSON.stringify([
    ...(part?.steps ?? []).filter(step => !isUpload(step)),
    { name: 'Run this part of the process-boundary suites', 'continue-on-error': true, run: isolated.run },
    { name: 'Verify the results of this part of them', run: isolated.judge },
  ]).replaceAll(CI_NODE_PROFILES.current24, CI_NODE_PROFILES.current22);
  if (!job || job.name !== `Tests on Node 22 (part \${{ matrix.part }} of ${parts})` || job.if !== '${{ !cancelled() }}' || job['continue-on-error'] || job.env !== undefined
      || JSON.stringify(job.strategy) !== JSON.stringify(part?.strategy) || JSON.stringify(job.steps) !== sameSteps) {
    throw new Error(`The broad qualification must run the whole suite on Node ${CI_NODE_PROFILES.current22} too: job tests-on-node-22 has the steps of ${partId} `
      + `with that Node, without the upload, then \`${isolated.run}\` and \`${isolated.judge}\`, and nothing optional. ${partId} itself runs on the Node that FLUJO ships.`);
  }
}

function assertVerificationRunners(workflow) {
  for (const [id, job] of Object.entries(workflow?.jobs ?? {})) {
    // Their runners are checked by assertDesktopSystemsJob, assertLinuxKeyringJob,
    // assertContributorGuideJob, assertScriptedPilotJob,
    // assertBuildOnNode22Job and assertProductionQualificationJobs.
    if (['desktop-systems', 'system-key-store-linux', 'contributor-guide', 'scripted-pilot', 'build-on-node-22',
      ...PRODUCTION_QUALIFICATION_JOB_IDS].includes(id)) continue;
    if (Object.hasOwn(NON_LINUX_VERIFICATION_JOBS, id)) {
      if (job['runs-on'] !== NON_LINUX_VERIFICATION_JOBS[id][0]) throw new Error(`${id} must run on ${NON_LINUX_VERIFICATION_JOBS[id][0]}: ${NON_LINUX_VERIFICATION_JOBS[id][1]}`);
    } else if (['production-build', 'release-safety'].includes(id)) {
      const matrix = job.strategy?.matrix;
      if (job['runs-on'] !== VERIFICATION_MATRIX_RUNNER
          || !matrix || Object.keys(matrix).length !== 1 || !Array.isArray(matrix.os)) {
        throw new Error(`${id} must pin Linux to Ubuntu 24.04, preserve Windows selection and retain its exact OS matrix.`);
      }
    } else if (job['runs-on'] !== 'ubuntu-24.04') {
      throw new Error(`${id} must run verification on the qualified Ubuntu 24.04 image.`);
    }
  }
}

export function assertNodeRuntimeWorkflowContract(workflows, { mainIntegration = false } = {}) {
  const profiles = [...new Set(Object.values(CI_NODE_PROFILES))];
  for (const [file, workflow] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
      const steps = job.steps ?? [];
      const setups = steps.flatMap((step, index) => step.uses?.startsWith('actions/setup-node@') ? [index] : []);
      if (steps.some((step) => /(?:^|\s)(?:node|npm|npx)(?:\s|$)/m.test(step.run ?? '')) && !setups.length) {
        throw new Error(`${file}/${id} executes Node commands without an exact verified runtime.`);
      }
      const versions = setups.map((index) => steps[index].with?.['node-version']);
      const qualification = file === 'verify.yml' && !mainIntegration && Object.hasOwn(QUALIFICATION_RUNTIMES, id);
      // The broad run builds once on Node 24 and checks that build in the qualification jobs.
      const productionBuild = mainIntegration ? [CI_NODE_PROFILES.current24, ...profiles.slice(1)] : [CI_NODE_PROFILES.current24];
      const expected = file === 'verify.yml' && id === 'production-build' ? productionBuild
        : qualification ? QUALIFICATION_RUNTIMES[id]
          : setups.map(() => file === 'publish-npm.yml' || (file === 'verify.yml' && SHIPPED_NODE_JOB_IDS.includes(id)) ? CI_NODE_PROFILES.current24 : CI_NODE_PROFILES.current22);
      if (JSON.stringify(versions) !== JSON.stringify(expected)) throw new Error(`${file}/${id} has a missing or unpinned CI runtime profile.`);
      if (versions.includes(MATRIX_NODE) && JSON.stringify(job.strategy?.matrix?.node) !== JSON.stringify(profiles.slice(1))) {
        throw new Error(`${file}/${id} must check on exactly the supported Node profiles: matrix.node ${JSON.stringify(profiles.slice(1))}.`);
      }
      for (const [position, index] of setups.entries()) {
        const version = versions[position];
        const guard = steps[index + 1];
        const command = `node scripts/verify-ci-node.mjs ${version} --record`;
        const selected = isApplicationSelection(file, id, steps[index].if) && guard?.if === steps[index].if;
        if ((!selected && (steps[index].if !== undefined || guard?.if !== undefined)) || steps[index]['continue-on-error'] || guard?.run !== command || guard['continue-on-error']) {
          throw new Error(`${file}/${id} must verify official binary identity immediately after every runtime selection.`);
        }
      }
      if (setups.length && steps.slice(0, setups[0]).some((step) => /(?:^|\s)(?:node|npm|npx)(?:\s|$)/m.test(step.run ?? ''))) {
        throw new Error(`${file}/${id} executes Node commands before runtime verification.`);
      }
    }
  }
  const contractTests = ['verification-contract', 'workflow-contract', 'verify-repository-rules', 'verify-ci-node', 'node-runtime', 'scanner-workflow-contract', 'probe-filesystem-identity', 'selector-parser-security', 'qualify-conversation-recovery']
    .map((name) => `scripts/${name}.test.mjs`);
  const contractSteps = workflows['verify.yml']?.jobs?.['workflow-contract']?.steps ?? [];
  const contractCheckout = contractSteps.find(step => step.uses?.startsWith('actions/checkout@'));
  if (contractCheckout?.with?.['fetch-depth'] !== 0) {
    throw new Error('Workflow integrity checks require full history for the pinned historical fixtures.');
  }
  if (!contractSteps.some((step) => {
    const words = step.run?.trim().split(/\s+/) ?? [];
    return words[0] === 'node' && words[1] === '--test'
      && contractTests.every((file) => words.includes(file))
      && words.slice(2).every((file) => /^scripts\/[\w.-]+\.test\.mjs$/.test(file))
      && step.if === undefined && !step['continue-on-error'];
  })) {
    throw new Error('The guarded workflow-contract job must enforce all canonical runtime and verification fixtures without filters or tolerated failures.');
  }
  const build = workflows['verify.yml']?.jobs?.['production-build'];
  const production = [build, ...(mainIntegration ? [] : PRODUCTION_QUALIFICATION_JOB_IDS.map(id => workflows['verify.yml']?.jobs?.[id]))];
  if (production.some(job => job?.env?.NODE_OPTIONS || job?.env?.NODE_V8_OPTIONS) || workflows['verify.yml']?.env?.NODE_OPTIONS) {
    throw new Error('Production qualification must leave heap selection to the repository build launcher.');
  }
  const steps = build?.steps ?? [];
  if (production.flatMap(job => job?.steps ?? []).some((step) => step.env?.NODE_OPTIONS || step.env?.NODE_V8_OPTIONS || /--max-old-space-size|NODE_OPTIONS=/i.test(step.run ?? ''))) {
    throw new Error('Production qualification steps must not override the heap selected by the repository build launcher.');
  }
  if (!steps.some((step) => step.name === 'Build with the ordinary command and memory-scaled Node heap' && step.run === 'npm run build')) {
    throw new Error('The ordinary build with the repository-scaled heap must remain mandatory.');
  }
  if (steps.flatMap(step => (step.run ?? '').split('\n')).filter(line => line === 'npm run build').length !== 1
      || steps.flatMap(step => (step.run ?? '').split('\n')).filter(line => line === 'npm ci --include=dev').length !== 1) {
    throw new Error('Production qualification must install and build once per operating system.');
  }
  const keepsRuntimeEvidence = jobSteps => jobSteps.some((step) => step.uses?.startsWith('actions/upload-artifact@') && step.if === 'always()'
    && step.with?.path === 'ci-node-runtime/' && step.with['if-no-files-found'] === 'error');
  if (mainIntegration) {
    const verified = SUPPORTED_NODES.map((version) => steps.findIndex((step) => step.run === `node scripts/verify-ci-node.mjs ${version} --record` && step.if === APPLICATION_CHANGED));
    const qualification = steps[Math.max(...verified) + 1];
    if (verified.some((index) => index < 0) || qualification?.shell !== 'bash' || qualification.run !== SMOKE_EACH_NODE_COMMAND
        || (qualification.if !== undefined && qualification.if !== APPLICATION_CHANGED) || qualification['continue-on-error'] || qualification.env !== undefined) {
      throw new Error(`Node ${SUPPORTED_NODES.join(' and ')} must enforce actual packed-process acceptance of the built artifacts with shell failure propagation: `
        + `after selecting and verifying each of them, run "${SMOKE_EACH_NODE_COMMAND.trim().replaceAll('\n', '; ')}".`);
    }
  } else {
    const smoke = workflows['verify.yml']?.jobs?.['mcp-artifact-smoke']?.steps ?? [];
    const index = smoke.findIndex((step) => step.run === `node scripts/verify-ci-node.mjs ${MATRIX_NODE} --record`);
    const qualification = smoke[index + 1];
    if (index < 0 || qualification?.shell !== 'bash' || qualification.run !== SMOKE_COMMAND
        || qualification.if !== undefined || qualification['continue-on-error'] || qualification.env !== undefined) {
      throw new Error(`mcp-artifact-smoke must enforce actual packed-process acceptance of the built artifacts on Node ${profiles.slice(1).join(' and ')}, `
        + `right after selecting and verifying ${MATRIX_NODE}, with shell failure propagation ("${SMOKE_COMMAND.trim().replaceAll('\n', '; ')}").`);
    }
    for (const command of WINDOWS_MCP_CHECKS) {
      if (smoke.findIndex((step) => step.run === command) <= index) {
        throw new Error(`mcp-artifact-smoke must run "${command}" on both systems. No other check runs it on Windows, and the installer is signed relying on it: `
          + 'a release is cut only after this full check passed (scripts/release-readiness.mjs).');
      }
    }
    if (!keepsRuntimeEvidence(smoke)) throw new Error('mcp-artifact-smoke must retain its runtime measurement evidence even after a failure.');
  }
  if (!keepsRuntimeEvidence(steps)) {
    throw new Error('Production runtime measurement evidence must be retained even after a failure.');
  }
}

/**
 * The broad run checks each production build in jobs that run side by side, so the Windows
 * checks (about 30 minutes each) no longer wait for one another. The build job keeps its whole
 * finished build; each qualification job installs on the build's Node, unpacks exactly that
 * build of the same run and system, never builds again, and runs its check with nothing optional.
 */
export function assertProductionQualificationJobs(workflow) {
  const fail = (what) => {
    throw new Error(`Production qualification ${what}. production-build keeps its build as "${PRODUCTION_BUILD_ARTIFACT}" `
      + `(${PRODUCTION_BUILD_PATHS.join(' ')}), and ${PRODUCTION_QUALIFICATION_JOB_IDS.join(', ')} each unpack that artifact after npm ci and before their check.`);
  };
  const build = workflow?.jobs?.['production-build'];
  const buildSteps = build?.steps ?? [];
  const built = buildSteps.findIndex(step => step.run === 'npm run build');
  const kept = buildSteps.findIndex(step => uploads(step) && step.with?.name === PRODUCTION_BUILD_ARTIFACT);
  const keep = buildSteps[kept];
  const paths = String(keep?.with?.path ?? '').split('\n').map(line => line.trim()).filter(Boolean);
  if (built < 0 || kept <= built || ![undefined, APPLICATION_CHANGED].includes(keep.if) || keep['continue-on-error']
      || JSON.stringify(paths) !== JSON.stringify(PRODUCTION_BUILD_PATHS) || keep.with['include-hidden-files'] !== true
      || keep.with['if-no-files-found'] !== 'error' || keep.with.overwrite !== true || !(keep.with['retention-days'] >= DAYS_TO_RUN_FAILED_JOBS_AGAIN)) {
    fail(`must keep the whole finished build right after it is built, for ${DAYS_TO_RUN_FAILED_JOBS_AGAIN} days so failed jobs can run again, failing when it is missing`);
  }
  for (const id of PRODUCTION_QUALIFICATION_JOB_IDS) {
    const job = workflow.jobs[id];
    const steps = job?.steps ?? [];
    const matrix = job?.strategy?.matrix ?? {};
    const checkout = steps.find(step => step.uses?.startsWith('actions/checkout@'));
    const install = steps.findIndex(step => step.run === 'npm ci --include=dev');
    const downloads = steps.flatMap((step, index) => step.uses?.startsWith('actions/download-artifact@') ? [index] : []);
    const unpack = steps[downloads[0]];
    const lines = steps.flatMap(step => (step.run ?? '').split('\n'));
    if (!job || [job.needs].flat().join() !== 'production-build' || !isQualificationJob('verify.yml', id, job) || job['continue-on-error']
        || job.env !== undefined || job['runs-on'] !== VERIFICATION_MATRIX_RUNNER || job.strategy?.['fail-fast'] !== false
        || Object.keys(matrix).join() !== (Object.hasOwn(matrix, 'node') ? 'os,node' : 'os')
        || JSON.stringify(matrix.os) !== JSON.stringify(build?.strategy?.matrix?.os)
        || checkout?.with?.['fetch-depth'] !== 0 || install < 0 || downloads.length !== 1 || downloads[0] <= install
        || JSON.stringify(unpack.with) !== JSON.stringify({ name: PRODUCTION_BUILD_ARTIFACT }) || unpack.if !== undefined
        || lines.filter(line => line === 'npm ci --include=dev').length !== 1 || lines.some(line => /\bnpm run build\b|\bnext build\b/.test(line))
        || steps.some(step => step['continue-on-error'] || (step.if !== undefined && !(uploads(step) && step.if === 'always()')))) {
      fail(`job ${id} must run after production-build on the same systems (${QUALIFICATION_IF}, fail-fast off), from a full-history checkout, `
        + 'install once, unpack the build of its own system and never build again, with nothing optional');
    }
  }
  const consumer = workflow.jobs['antigravity-consumer'].steps;
  const check = consumer.findIndex(step => step.run === ANTIGRAVITY_CONSUMER);
  if (check <= consumer.findIndex(step => step.uses?.startsWith('actions/download-artifact@'))) {
    fail(`job antigravity-consumer must run "${ANTIGRAVITY_CONSUMER}" on the unpacked build`);
  }
}

function assertInstallerProvenance(workflow) {
  if (!Object.hasOwn(workflow?.on ?? {}, 'workflow_dispatch') || Object.hasOwn(workflow.on, 'pull_request')) throw new Error('Installer validation must remain manual/release-only.');
  for (const id of ['powershell-tests', 'clean-windows']) {
    const checkout = workflow.jobs?.[id]?.steps?.find(step => step.uses?.startsWith('actions/checkout@'));
    if (checkout?.with?.['fetch-depth'] !== 0) {
      throw new Error('Installer decision checks require full history for the pinned signed checksum fixture.');
    }
  }
  const tagOnly = "${{ github.repository == 'mario-andreschak/FLUJO' && startsWith(github.ref, 'refs/tags/v') }}";
  const build = workflow?.jobs?.['installer-build'];
  const attest = workflow?.jobs?.['installer-attest'];
  const acceptance = workflow?.jobs?.['installer-acceptance'];
  const publish = workflow?.jobs?.['installer-publish'];
  if (!build || (build.permissions && Object.values(build.permissions).some((value) => value !== 'read' && value !== 'none'))
      || build.outputs?.artifact_id !== '${{ steps.installer-artifact.outputs.artifact-id }}'
      || build.outputs?.sha256 !== '${{ steps.installer-digest.outputs.sha256 }}'
      || attest?.if !== tagOnly || JSON.stringify(attest.needs) !== JSON.stringify(['installer-build', 'installer-acceptance'])
      || publish?.if !== tagOnly || JSON.stringify(publish.needs) !== JSON.stringify(['installer-build', 'installer-attest'])
      || attest.permissions?.['id-token'] !== 'write' || attest.permissions?.attestations !== 'write'
      || attest.permissions?.['artifact-metadata'] !== 'write' || attest.permissions?.contents !== 'read'
      || publish.permissions?.contents !== 'write' || publish.permissions?.attestations !== 'read'
      || publish.permissions?.['id-token']) {
    throw new Error('Installer build/sign/publication authority or original-artifact binding changed.');
  }
  const acceptanceDownload = acceptance?.steps?.find(step => step.uses?.startsWith('actions/download-artifact@'));
  const installedCheck = acceptance?.steps?.find(step => step.run === "./scripts/verify-windows-install.ps1 -BootstrapNode:('${{ matrix.os }}' -eq 'windows-2025') -ExistingOutdatedNode:('${{ matrix.os }}' -eq 'windows-2022')");
  if (acceptance?.needs !== 'installer-build' || acceptance.if || acceptance['continue-on-error']
      || acceptance['runs-on'] !== '${{ matrix.os }}'
      || JSON.stringify(acceptance.strategy?.matrix?.os) !== JSON.stringify(['windows-2022', 'windows-2025'])
      || acceptanceDownload?.with?.['artifact-ids'] !== '${{ needs.installer-build.outputs.artifact_id }}'
      || acceptanceDownload.with.path !== 'installer/Output'
      || acceptance.env?.EXPECTED_INSTALLER_SHA256 !== '${{ needs.installer-build.outputs.sha256 }}'
      || !installedCheck || installedCheck.if || installedCheck['continue-on-error']
      || acceptance.steps.some(step => /ISCC\.exe|npm run build/.test(step.run ?? ''))) {
    throw new Error('Installer acceptance must install and launch the original compiled bytes before signing.');
  }
  const compile = build.steps.findIndex((step) => step.name === 'Compile and validate the installer');
  const originalDigest = build.steps.findIndex((step) => step.id === 'installer-digest');
  const upload = build.steps.findIndex((step) => step.id === 'installer-artifact');
  if (compile < 0 || originalDigest <= compile || upload <= originalDigest
      || build.steps[originalDigest].run !== 'node scripts/installer-release.mjs digest'
      || build.steps[originalDigest].if || build.steps[originalDigest]['continue-on-error']) {
    throw new Error('Installer digest must be emitted from the compiled original before upload.');
  }
  for (const job of [attest, publish]) {
    const download = job.steps.find((step) => step.uses?.startsWith('actions/download-artifact@'));
    if (job.env?.INSTALLER_RELEASE_DIR !== 'installer/Output'
        || download?.with?.path !== '${{ env.INSTALLER_RELEASE_DIR }}') {
      throw new Error('Installer signing/publication must download into the declared workspace artifact directory.');
    }
    if (job['continue-on-error'] || download?.with?.['artifact-ids'] !== '${{ needs.installer-build.outputs.artifact_id }}'
        || job.env?.EXPECTED_INSTALLER_SHA256 !== '${{ needs.installer-build.outputs.sha256 }}'
        || job.steps.some((step) => /choco install|ISCC\.exe|npm run build/.test(step.run ?? ''))) {
      throw new Error('Installer signing/publication must reuse the original artifact without rebuilding.');
    }
  }
  const steps = attest.steps;
  const gate = steps.findIndex((step) => step.run === 'node scripts/require-release-verification.mjs installer');
  const bytes = steps.findIndex((step) => step.run === 'node scripts/installer-release.mjs validate');
  const signature = steps.findIndex((step) => step.uses?.startsWith('actions/attest@'));
  const verify = publish.steps.findIndex((step) => step.run === 'node scripts/installer-release.mjs verify-signatures');
  const recheck = publish.steps.findIndex((step) => step.run === 'node scripts/require-release-verification.mjs installer');
  const attach = publish.steps.findIndex((step) => step.uses?.startsWith('softprops/action-gh-release@'));
  const mandatory = [steps[gate], steps[bytes], steps[signature], publish.steps[verify], publish.steps[recheck], publish.steps[attach]];
  if (gate < 0 || bytes <= gate || signature <= bytes || verify < 0 || recheck <= verify || attach <= recheck
      || mandatory.some((step) => !step || step.if || step['continue-on-error'])
      || steps[signature].with?.['subject-checksums'] !== '${{ env.INSTALLER_RELEASE_DIR }}/installer-SHA256SUMS'
      || publish.steps[attach].with?.fail_on_unmatched_files !== true) {
    throw new Error('Installer signing and publication must require fresh main checks, original bytes and official signatures.');
  }
}

// Write access that can publish, sign or tag something people download.
const PUBLISHING_PERMISSIONS = ['contents', 'packages', 'id-token', 'attestations', 'artifact-metadata', 'pages'];
const RELEASE_GATE = /^node scripts\/require-release-verification\.mjs (?:npm|image|installer)$/;
const SIGNING_OR_PUBLISHING_ACTION = /^(?:actions\/attest|softprops\/action-gh-release|actions\/deploy-pages)@/;
const SIGNING_OR_PUBLISHING_COMMAND = /scripts\/(?:npm-release\.mjs (?:publish|finalize)|image-release\.mjs (?:candidate|promote))\b|\b(?:docker push|npm publish|gh release (?:create|upload|edit))\b/;

/**
 * Jobs that hold publishing permissions but do not publish a release. This list
 * may only shrink; every new entry needs a reason a reviewer can check.
 */
export const RELEASE_GATE_EXCEPTIONS = Object.freeze({
  'pages.yml/deploy': 'Publishes the project website from main; it is not a downloadable release.',
  'publish-cloud-worker.yml/publish': 'Advances the separate cloud-worker channel after smoke-testing the exact image it pushes; it is not a release.',
  'publish-npm.yml/diagnose-oidc': 'Only checks the npm trusted-publisher token exchange; it never publishes.',
  'release-evidence.yml/attach': 'Adds read-only evidence and reassessment pages to a release that already exists; it publishes no installable file.',
});

/**
 * Every job that can publish or sign must first require the successful
 * exact-commit main verification run, unconditionally, before its first
 * publishing or signing step. A new release workflow that forgets this fails.
 */
export function assertReleaseVerificationGates(workflows) {
  for (const key of Object.keys(RELEASE_GATE_EXCEPTIONS)) {
    const [file, id] = key.split('/');
    if (!workflows[file]?.jobs?.[id]) throw new Error(`Release gate exception ${key} no longer matches a job; remove it.`);
  }
  for (const [file, workflow] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(workflow?.jobs ?? {})) {
      const permissions = job.permissions ?? workflow.permissions ?? {};
      const canPublish = typeof permissions === 'string'
        ? permissions === 'write-all'
        : PUBLISHING_PERMISSIONS.some((name) => permissions[name] === 'write');
      if (!canPublish || Object.hasOwn(RELEASE_GATE_EXCEPTIONS, `${file}/${id}`)) continue;
      const steps = job.steps ?? [];
      const gate = steps.findIndex((step) => RELEASE_GATE.test(step.run?.trim().split('\n')[0] ?? ''));
      const firstPublication = steps.findIndex((step) => SIGNING_OR_PUBLISHING_ACTION.test(step.uses ?? '')
        || SIGNING_OR_PUBLISHING_COMMAND.test(step.run ?? ''));
      if (gate < 0 || steps[gate].if !== undefined || steps[gate]['continue-on-error']
          || (firstPublication >= 0 && firstPublication < gate)) {
        throw new Error(`${file}/${id} can publish or sign without first requiring successful exact-commit main verification.`);
      }
    }
  }
}

const PROOF_STEP = 'node scripts/release-preflight.mjs full-check';
const RELEASES = '${{ !inputs.diagnose_oidc }}';
/** The jobs of publish-npm.yml that build and publish nothing. */
const BEFORE_THE_PROOF = ['diagnose-oidc', 'claim', 'preflight', 'proof', 'wake-release-supervisor'];

/**
 * Everything the npm release run builds, signs, publishes or tags waits for the proof of the exact commit it releases. The
 * installer, the image and the desktop apps need nothing of their own: only that run makes the tag and starts them.
 */
export function assertReleaseProof(workflow) {
  const { jobs = {} } = workflow ?? {};
  const { proof } = jobs;
  const steps = (proof?.steps ?? []).filter((step) => step.run === PROOF_STEP);
  if (proof?.if !== RELEASES || proof['continue-on-error'] || steps.length !== 1 || steps[0].if !== undefined || steps[0]['continue-on-error']
      || steps[0].env?.RELEASE_UNPROVEN !== '${{ inputs.unproven }}' || workflow.env?.RELEASE_SHA !== '${{ inputs.expected_sha }}'
      || workflow.on?.workflow_dispatch?.inputs?.unproven?.default !== false) {
    throw new Error(`publish-npm.yml/proof must run "${PROOF_STEP}" for the commit being released, with nothing optional but a person's "unproven".`);
  }
  const waitsForProof = (id) => id === 'proof' || (jobs[id]?.if === RELEASES && [jobs[id].needs ?? []].flat().some(waitsForProof));
  for (const id of Object.keys(jobs).filter((name) => !BEFORE_THE_PROOF.includes(name))) {
    if (!waitsForProof(id)) throw new Error(`publish-npm.yml/${id} must wait for the job "proof": people may only get a commit a full check proved.`);
  }
}

const PACKAGED_ACCEPTANCE = 'node scripts/packaged-acceptance.mjs ';
/**
 * What each shipped form is upgraded from. The installer and a release tag are checked after npm got the release, so there
 * `npm:latest` would upgrade the release to itself. On main the newest release is older code, whatever its number says.
 */
const FROM_OLDER_RELEASE = '--from npm:previous';
const FROM_RELEASED_CODE = "--from npm:${{ startsWith(github.ref, 'refs/tags/v') && 'previous' || 'latest' }}";
/** The image release upgrades from this before it pushes, so there it is the release before. On a tag it is already the release under test. */
const FROM_PUBLISHED_IMAGE = '--from image:ghcr.io/mario-andreschak/flujo:latest';
const OPERATOR_RUNBOOK = 'node scripts/operator-runbook.mjs ';
export const PACKAGED_ACCEPTANCE_TESTS = 'node --test scripts/packaged-acceptance.test.mjs scripts/packaged-acceptance/low-disk.test.mjs scripts/packaged-acceptance/stand-ins.test.mjs scripts/operator-runbook.test.mjs';
const uploads = step => step.uses?.startsWith('actions/upload-artifact@');

/**
 * `command` runs exactly once in `file`/`id`, mandatory, after the step
 * `isBefore` finds and before the step `isAfter` finds; returns its index.
 */
function assertOrderedCommand(workflows, file, id, command, form, isBefore, isAfter, message) {
  const job = workflows[file]?.jobs?.[id];
  const steps = job?.steps ?? [];
  const indexes = steps.flatMap((step, index) => step.run?.includes(command) ? [index] : []);
  const step = steps[indexes[0]];
  const allowedCondition = file === 'verify.yml' && id === 'production-build' ? [undefined, APPLICATION_CHANGED] : [undefined];
  const before = steps.findIndex(isBefore);
  const after = steps.findIndex((item, index) => index > indexes[0] && isAfter(item));
  // Release jobs may be switched by their own dispatch inputs; a skipped one publishes nothing.
  const conditionalJob = file === 'verify.yml' && job?.if !== undefined && !isQualificationJob(file, id, job);
  if (!job || conditionalJob || job['continue-on-error'] || indexes.length !== 1 || !step.run.includes(form)
      || step['continue-on-error'] || !allowedCondition.includes(step.if) || before < 0 || before > indexes[0] || after < 0) {
    throw new Error(message);
  }
  return indexes[0];
}

/**
 * Every shipped form runs the same backup, restart, upgrade, disk-full,
 * schedule and restore checks before it is published, and the operator
 * runbook is followed word for word (#570). The broad run covers the npm
 * package on both systems, the installed Windows build and the Docker image.
 */
export function assertPackagedAcceptance(workflows, { mainIntegration = false } = {}) {
  const unpacksBuild = step => step.uses?.startsWith('actions/download-artifact@') && step.with?.name === PRODUCTION_BUILD_ARTIFACT;
  const keptAlways = step => uploads(step) && step.if === 'always()';
  const forms = [
    ['publish-npm.yml', 'prepare', '--form npm --tarballs ', FROM_OLDER_RELEASE, step => step.run === 'node scripts/npm-release.mjs prepare', uploads],
    ['publish-image.yml', 'candidate', '--form docker ', FROM_PUBLISHED_IMAGE, step => step.id === 'smoke', step => step.run === 'node scripts/image-release.mjs candidate'],
    ['installer.yml', 'installer-acceptance', '--form npm --app-root ', FROM_OLDER_RELEASE, step => step.run?.startsWith('./scripts/verify-windows-install.ps1'), uploads],
    ...(mainIntegration ? [] : [
      ['verify.yml', 'npm-package-acceptance', '--form npm --pack ', FROM_RELEASED_CODE, unpacksBuild, keptAlways],
      ['verify.yml', 'installed-windows-acceptance', '--form npm --app-root ', FROM_RELEASED_CODE, step => step.run?.startsWith('./scripts/verify-windows-install.ps1'), step => uploads(step) && step.if === 'always()'],
      ['verify.yml', 'image-acceptance', '--form docker ', FROM_PUBLISHED_IMAGE, step => step.uses?.startsWith('docker/build-push-action@') && step.with?.load === true && step.with?.push === false,
        step => uploads(step) && step.if === 'always()'],
    ]),
  ];
  for (const [file, id, form, from, isBefore, isAfter] of forms) {
    const index = assertOrderedCommand(workflows, file, id, PACKAGED_ACCEPTANCE, form, isBefore, isAfter,
      `${file}/${id} must run the backup, restart, upgrade, disk-full, schedule and restore checks on its shipped form after it is built and before it is kept or published.`);
    if (!workflows[file].jobs[id].steps[index].run.includes(` ${from}`)) {
      throw new Error(`${file}/${id} must check its shipped form as an upgrade from a published release (docs/corrections/a-release-is-never-upgraded-to-itself.md): give it "${from}".`);
    }
  }
  const installer = workflows['verify.yml']?.jobs?.['installed-windows-acceptance']?.steps ?? [];
  const compiled = installer.findIndex(step => step.run?.includes('installer\\flujo-setup.iss'));
  if (!mainIntegration && (compiled < 0 || compiled > installer.findIndex(step => step.run?.startsWith('./scripts/verify-windows-install.ps1')))) {
    throw new Error('The installed Windows build check must compile flujo-setup.exe from this revision before installing it.');
  }
  const runbooks = [
    ['publish-npm.yml', 'prepare', '--tarballs ', step => step.run?.includes(`${PACKAGED_ACCEPTANCE}--form npm`), uploads],
    ...(mainIntegration ? [] : [['verify.yml', 'operator-runbook', '--pack', unpacksBuild, keptAlways]]),
  ];
  for (const [file, id, form, isBefore, isAfter] of runbooks) {
    assertOrderedCommand(workflows, file, id, OPERATOR_RUNBOOK, form, isBefore, isAfter,
      `${file}/${id} must follow the operator runbook with the packages it checked, before they are kept or published.`);
  }
  const safety = workflows['verify.yml']?.jobs?.['release-safety']?.steps ?? [];
  const unit = safety.find(step => step.run === PACKAGED_ACCEPTANCE_TESTS);
  if (!unit || unit.if !== undefined || unit['continue-on-error']) {
    throw new Error(`Release safety must run the packaged acceptance and operator runbook tests on both operating systems: ${PACKAGED_ACCEPTANCE_TESTS}`);
  }
}

export const CONTAINER_SMOKE_TAG = 'flujo-container-smoke:${{ github.sha }}';
export const CONTAINER_SMOKE_COMMAND = 'set -euo pipefail\nnode scripts/smoke-container-image.mjs --image "flujo-container-smoke:${GITHUB_SHA}" --report "$RUNNER_TEMP/container-smoke/report.json"\n';
export const RELEASE_CONTAINER_SMOKE_COMMAND = 'set -euo pipefail\nnode scripts/smoke-container-image.mjs --image "$TESTED_IMAGE_ID"\n';

/**
 * The container image is built from every main-target change and from the release candidate,
 * and that exact image must pass the container smoke (#1408): its declared Node, its health
 * check and published port, a first chat and the voice check against local stand-ins, and a
 * hard stop that loses no finished turn.
 */
const isImageBuild = step => step.uses?.startsWith('docker/build-push-action@');
/** Only main's check writes this store; whoever builds the image of the same commit later takes the finished app from it. */
const IMAGE_BUILD_STORE = 'type=gha,scope=container-smoke';

function assertImageAppBuiltOnce(workflows, { mainIntegration }) {
  for (const [file, id] of [['publish-image.yml', 'candidate'], ...(mainIntegration ? [] : [['verify.yml', 'image-acceptance']])]) {
    const where = `${file}/${id}`;
    const steps = workflows[file]?.jobs?.[id]?.steps ?? [];
    const options = steps.find(isImageBuild)?.with ?? {};
    if (options['cache-from'] !== IMAGE_BUILD_STORE || options['cache-to'] !== undefined || steps.some(step => /npm run build\b/.test(step.run ?? ''))) {
      throw new Error(`${where} must take the image's app from what main's check of the commit stored (cache-from: ${IMAGE_BUILD_STORE}, no cache-to) `
        + 'and must not build the app beside the image: a build writes files into the image\'s source, so the stored one no longer fits and the app is built again.');
    }
  }
}

export function assertContainerSmoke(workflows, { mainIntegration = false } = {}) {
  assertImageAppBuiltOnce(workflows, { mainIntegration });
  const fail = (where, what) => {
    throw new Error(`${where} must ${what}. Run "${CONTAINER_SMOKE_COMMAND.split('\n')[1]}" right after building the image, `
      + 'with nothing optional; see docs/engineering/qualification/ci-node-runtime-verification.md, section "Container smoke".');
  };
  const optional = step => step.if !== undefined || step['continue-on-error'];
  const where = 'verify.yml/container-smoke';
  const job = workflows['verify.yml']?.jobs?.['container-smoke'];
  const steps = job?.steps ?? [];
  const build = steps.findIndex(isImageBuild);
  const smoke = steps.findIndex(step => step.run === CONTAINER_SMOKE_COMMAND);
  const keep = steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@') && step.with?.path === '${{ runner.temp }}/container-smoke/');
  const options = steps[build]?.with ?? {};
  if (!job || job.if !== undefined || job['continue-on-error'] || job.strategy !== undefined
      || !workflows['verify.yml'].jobs.verification?.needs?.includes('container-smoke')) {
    fail(where, 'always run as its own job, and the verification gate must need it');
  }
  if (build < 0 || optional(steps[build]) || options.context !== '.' || options.load !== true || options.push !== false
      || options.platforms !== 'linux/amd64' || options.tags !== CONTAINER_SMOKE_TAG
      || options['cache-from'] !== IMAGE_BUILD_STORE || !options['cache-to']?.includes(IMAGE_BUILD_STORE)) {
    fail(where, `build the image from this checkout (context ".", linux/amd64, load, no push) as ${CONTAINER_SMOKE_TAG} and store it for the release (${IMAGE_BUILD_STORE})`);
  }
  if (smoke <= build || optional(steps[smoke]) || steps[smoke].shell !== 'bash') fail(where, 'run the container smoke on the image it built');
  if (keep <= smoke || steps[keep].if !== 'always()') fail(where, 'keep the container smoke report even after a failure');
  const candidate = workflows['publish-image.yml']?.jobs?.candidate?.steps ?? [];
  const tested = candidate.findIndex(step => step.id === 'smoke');
  const release = candidate.findIndex(step => step.run === RELEASE_CONTAINER_SMOKE_COMMAND);
  const push = candidate.findIndex(step => step.run === 'node scripts/image-release.mjs candidate');
  if (tested < 0 || release <= tested || push <= release || optional(candidate[release]) || candidate[release].shell !== 'bash'
      || candidate[release].env?.TESTED_IMAGE_ID !== '${{ steps.smoke.outputs.image_id }}') {
    fail('publish-image.yml/candidate', 'run the container smoke on the exact tested image before it is pushed');
  }
}

/**
 * Microsoft's WinGet setup asks GitHub for its latest release. Anonymous, it shares the hosted
 * worker's address limit and failed the 3.48.13 release (#1517); the workflow's read-only token lifts it.
 */
export function assertSignedInWinGetSetup(workflows) {
  for (const [file, workflow] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(workflow?.jobs ?? {})) {
      for (const step of job?.steps ?? []) {
        if (step.run?.includes('./scripts/prepare-windows-installer-runner.ps1') && step.env?.GH_TOKEN !== '${{ github.token }}') {
          throw new Error(`${file}/${id} must give the WinGet setup step GH_TOKEN: \${{ github.token }} so Microsoft's setup asks GitHub signed in instead of hitting the shared anonymous limit.`);
        }
      }
    }
  }
}

/**
 * The Codex a shipped FLUJO runs is checked where it is installed: the Windows
 * installer's fresh install runs one conversation, a restart and a cancel with
 * its own Codex, and release safety runs the same checks on both systems.
 */
export function assertPackagedCodexAcceptance(workflows) {
  const installer = workflows['installer.yml']?.jobs?.['installer-acceptance']?.steps ?? [];
  const acceptance = installer.findIndex(step => step.run?.includes(PACKAGED_ACCEPTANCE));
  const codex = installer.findIndex(step => step.run?.includes('node scripts/packaged-codex-acceptance.mjs --app-root $appRoot --report '));
  const upload = installer.findIndex(step => step.uses?.startsWith('actions/upload-artifact@'));
  if (codex < 0 || codex < acceptance || codex > upload || installer[codex].if !== undefined || installer[codex]['continue-on-error']
      || !installer[codex].run.includes("'FLUJO fresh install'")) {
    throw new Error('installer.yml/installer-acceptance must run the Codex checks on the fresh install after it is installed and before its evidence is kept.');
  }
  const safety = workflows['verify.yml']?.jobs?.['release-safety']?.steps ?? [];
  const unit = safety.find(step => step.run === 'node --test scripts/packaged-codex-acceptance.test.mjs');
  if (!unit || unit.if !== undefined || unit['continue-on-error']) {
    throw new Error('Release safety must run the shipped Codex checks on both operating systems.');
  }
}

/**
 * The release sweep only reports (docs/release-sweep.md): its jobs may file issues but never push code,
 * open pull requests or publish, and the job that can file issues never installs or runs FLUJO.
 */
export function assertReleaseSweepReportsOnly(workflow) {
  if (!workflow) return;
  for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
    const permissions = job.permissions;
    if (!permissions || typeof permissions !== 'object'
        || Object.entries(permissions).some(([name, value]) => value === 'write' && name !== 'issues')) {
      throw new Error(`release-sweep.yml/${id} must declare its own permissions and may write nothing but issues: `
        + 'the sweep reports problems; it never pushes code, opens pull requests or publishes.');
    }
    if (permissions.issues === 'write' && (job.steps ?? []).some((step) => /\bnpm (?:ci|install)\b|\bnpx\b|release-sweep\/run\.mjs/.test(step.run ?? ''))) {
      throw new Error(`release-sweep.yml/${id} can file issues, so it must not install or run FLUJO. `
        + 'Run the sweep in a read-only job and pass its report on as an artifact.');
    }
  }
}

const SWEEP_MAX_JOB_MINUTES = 120;

/**
 * The release sweep runs after every published release with no switch to turn it on (#1449: no flags), needs
 * only the built-in GITHUB_TOKEN, files for real (the reporter's own cap and dedup keep that safe) and is bounded
 * in time (docs/release-sweep.md).
 */
export function assertReleaseSweepRunsByDefault(workflow) {
  if (!workflow) return;
  const fail = (message) => { throw new Error(`release-sweep.yml ${message}`); };
  const trigger = workflow.on?.workflow_run;
  if (!trigger?.workflows?.includes('Publish npm release') || !trigger.types?.includes('completed')) {
    fail('must start when a "Publish npm release" run completes, so every release is swept without anyone starting it.');
  }
  const text = JSON.stringify(workflow);
  if (/\bvars\./.test(text)) {
    fail('must not depend on repository variables: the sweep runs after every release by default, with no switch to set (#1449). '
      + 'Remove the vars. condition instead of asking for a setting.');
  }
  if (/\bsecrets\./.test(text)) {
    fail('must need nothing but the built-in token: use ${{ github.token }} with the issues: write permission, never a secret.');
  }
  const jobs = Object.entries(workflow.jobs ?? {});
  for (const [id, job] of jobs) {
    const minutes = job['timeout-minutes'];
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > SWEEP_MAX_JOB_MINUTES) {
      fail(`/${id} must set timeout-minutes between 1 and ${SWEEP_MAX_JOB_MINUTES}, so a stuck sweep ends on its own.`);
    }
  }
  const filers = jobs.filter(([, job]) => job.permissions?.issues === 'write');
  const filing = filers.flatMap(([id, job]) => (job.steps ?? []).filter((step) => /release-sweep\/report-issues\.mjs/.test(step.run ?? ''))
    .map((step) => ({ id, job, step })));
  if (filers.length !== 1 || filing.length !== 1 || !/(?:^|\s)--file(?:\s|$)/.test(filing[0].step.run)
      || filing[0].step.if !== undefined || filing[0].job.if !== undefined || filing[0].step['continue-on-error']) {
    fail('must have exactly one job with issues: write, and it must run report-issues.mjs with --file on every run. '
      + 'Filing is safe by default (fingerprints, dedup, a cap per run); do not make it conditional.');
  }
  if (!/--total-timeout \d+/.test(text)) fail('must pass --total-timeout to run.mjs, so the sweep writes its report before the job time runs out.');
}

/** About twice as long as the longest check takes, now that the long ones run in parts. */
const LONGEST_CHECK_MINUTES = 45;
/** Runs only when a person asks for it, and nothing waits for it. */
const isOnRequest = (job) => job.if?.includes('inputs.persona_memory_profile');

/** A check that stands still is ended soon, not after GitHub's six hours: every release waits for the slowest one. */
export function assertChecksEnd(workflow) {
  for (const [id, job] of Object.entries(workflow?.jobs ?? {})) {
    if (!(job['timeout-minutes'] <= LONGEST_CHECK_MINUTES) && !isOnRequest(job)) {
      throw new Error(`The check ${id} needs timeout-minutes of at most ${LONGEST_CHECK_MINUTES}. One that takes longer belongs in parts that run side by side.`);
    }
  }
}

export function assertFullWorkflowContract(workflows, { mainIntegration = false } = {}) {
  assertChecksEnd(workflows['verify.yml']);
  assertInstallerProvenance(workflows['installer.yml']);
  assertSignedInWinGetSetup(workflows);
  assertReleaseSweepReportsOnly(workflows['release-sweep.yml']);
  assertReleaseSweepRunsByDefault(workflows['release-sweep.yml']);
  assertReleaseVerificationGates(workflows);
  assertReleaseProof(workflows['publish-npm.yml']);
  assertPackagedAcceptance(workflows, { mainIntegration });
  assertPackagedCodexAcceptance(workflows);
  assertContainerSmoke(workflows, { mainIntegration });
  const releaseSteps = workflows['verify.yml']?.jobs?.['release-safety']?.steps ?? [];
  const installerDecisions = releaseSteps.find(step => step.name === 'Verify Windows installer decisions before publication');
  if (releaseSteps.find(step => step.uses?.startsWith('actions/checkout@'))?.with?.['fetch-depth'] !== 0
      || installerDecisions?.if !== "runner.os == 'Windows'" || installerDecisions.shell !== 'powershell'
      || installerDecisions['continue-on-error']
      || installerDecisions.run !== 'Install-Module Pester -RequiredVersion 5.7.1 -Scope CurrentUser -Force -SkipPublisherCheck\nImport-Module Pester -RequiredVersion 5.7.1\nInvoke-Pester -Path tests/installer.Tests.ps1 -CI\n') {
    throw new Error('Release safety must enforce the full Windows installer decisions with pinned Pester and historical fixtures before publication.');
  }
  assertNodeRuntimeWorkflowContract(workflows, { mainIntegration });
  assertScannerWorkflowContract(workflows['verify.yml']);
  const docsWorkflow = workflows['scorecard-source.yml'];
  const docs = docsWorkflow?.jobs?.['scorecard-source'];
  const docsSteps = docs?.steps ?? [];
  const capture = docsSteps.findIndex(step => step.run === 'node scripts/check-scorecard-ci.mjs "${{ runner.temp }}/scorecard-source-checks"');
  if (!docsWorkflow?.on || !Object.hasOwn(docsWorkflow.on, 'workflow_dispatch') || Object.hasOwn(docsWorkflow.on, 'pull_request') || Object.hasOwn(docsWorkflow.on, 'push')
      || docs?.if !== undefined || docs?.['continue-on-error'] || docs?.strategy?.['fail-fast'] !== false
      || JSON.stringify(docs?.strategy?.matrix?.os) !== JSON.stringify(['ubuntu-latest', 'windows-latest'])
      || docsWorkflow.env?.NODE_OPTIONS || docs.env?.NODE_OPTIONS
      || capture < 0 || docsSteps[capture].if !== undefined || docsSteps[capture]['continue-on-error']
      || docsSteps[capture - 1]?.run !== `node scripts/verify-ci-node.mjs ${CI_NODE_PROFILES.current22} --record`
      || !docsSteps.some(step => step.uses?.startsWith('actions/checkout@') && step.with?.['fetch-depth'] === 0)) {
    throw new Error('Dedicated Docs CI must retain both OSes, full Git history and mandatory direct capture after the verified runtime.');
  }
  for (const path of ['${{ runner.temp }}/scorecard-source-checks/', 'ci-node-runtime/']) {
    if (!docsSteps.some(step => step.uses?.startsWith('actions/upload-artifact@') && step.if === 'always()'
        && !step['continue-on-error'] && step.with?.path === path && step.with['if-no-files-found'] === 'error')) {
      throw new Error('Dedicated Docs CI must retain source and binary evidence even on failure.');
    }
  }
  for (const [file, workflow] of Object.entries(workflows)) {
    if (!workflow?.permissions || typeof workflow.permissions !== 'object'
        || Object.values(workflow.permissions).some((value) => value !== 'read' && value !== 'none')) {
      throw new Error(`${file} must declare a read-only workflow permission default.`);
    }
    for (const job of Object.values(workflow.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (step.uses && !/^[\w.-]+\/[\w./-]+@[a-f0-9]{40}$/.test(step.uses)) {
          throw new Error(`${file} has a mutable or unsupported action reference: ${step.uses}`);
        }
        if (step.uses?.startsWith('actions/checkout@') && step.with?.['persist-credentials'] !== false) {
          throw new Error(`${file} must not persist its job token in the checkout.`);
        }
      }
    }
  }
  const journey = workflows['persona-browser-journey.yml']?.jobs?.journey;
  const journeySteps = journey?.steps ?? [];
  const checkout = journeySteps.findIndex((step) => step.uses?.startsWith('actions/checkout@'));
  const trust = journeySteps.findIndex((step) => step.name === 'Verify the selected trusted checkout');
  const install = journeySteps.findIndex((step) => step.run === 'npm ci --include=dev');
  const guard = journeySteps[trust];
  const ancestry = guard?.run?.indexOf('git merge-base --is-ancestor "$PERSONA_JOURNEY_COMMIT" "$WORKFLOW_SHA"') ?? -1;
  const detach = guard?.run?.indexOf('git checkout --detach "$PERSONA_JOURNEY_COMMIT"') ?? -1;
  if (checkout < 0 || trust <= checkout || install <= trust
      || journeySteps[checkout].with?.ref !== '${{ github.sha }}'
      || guard?.env?.WORKFLOW_SHA !== '${{ github.sha }}'
      || guard.if !== undefined || guard['continue-on-error'] || ancestry < 0 || detach <= ancestry
      || !guard.run.startsWith('test "$(git rev-parse HEAD)" = "$WORKFLOW_SHA"\n')
      || !guard.run.includes('test "$(git rev-parse HEAD)" = "$PERSONA_JOURNEY_COMMIT"')
      || journeySteps.some((step) => step.with?.cache || step.uses?.startsWith('actions/cache'))) {
    throw new Error('Selected-release journeys must verify ancestry from the workflow checkout before detaching or installing, without shared caches.');
  }
  const workflow = workflows['verify.yml'];
  assertVerificationRunners(workflow);
  if (!workflow || !Object.hasOwn(workflow.on, 'workflow_dispatch') || (!mainIntegration && (Object.hasOwn(workflow.on, 'pull_request') || Object.hasOwn(workflow.on, 'push')))) {
    throw new Error('Broad qualification must be explicitly dispatched; it cannot run on every PR or push.');
  }
  for (const id of [...FULL_JOB_IDS, ...GATED_JOB_IDS]) {
    const job = workflow.jobs[id];
    if (!job || (job.if !== undefined && !isJoiningJob(id, job)) || job['continue-on-error']) throw new Error(`Required job ${id} cannot be conditional or optional.`);
    for (const step of job.steps ?? []) {
      if (!step.run) continue;
      if (step.if !== undefined && !isApplicationSelection('verify.yml', id, step.if)
          && !(id === 'release-safety' && step === installerDecisions)) throw new Error(`Required command in ${id} cannot be conditional.`);
      if (step['continue-on-error'] && !isPartRun(id, step)) {
        throw new Error(`Unapproved optional command in ${id}.`);
      }
    }
  }
  for (const id of ['production-build', 'release-safety']) {
    if (JSON.stringify(workflow.jobs[id].strategy?.matrix?.os) !== JSON.stringify(mainIntegration && id === 'production-build' ? ['ubuntu-latest'] : ['ubuntu-latest', 'windows-latest'])) {
      throw new Error(`${id} has an unexpected platform matrix.`);
    }
    if (workflow.jobs[id].strategy['fail-fast'] !== false) {
      throw new Error(`${id} must run each system to its end (fail-fast: false): otherwise one failure cancels the other system and hides what is wrong there.`);
    }
  }
  const names = [...FULL_JOB_IDS, 'verification'].flatMap((id) => {
    const job = workflow.jobs[id];
    return job.strategy?.matrix?.os
      ? job.strategy.matrix.os.map((os) => job.name.replace('${{ matrix.os }}', os))
      : job.strategy?.matrix?.language
        ? job.strategy.matrix.language.map((language) => job.name.replace('${{ matrix.language }}', language))
        : [job.name];
  });
  if (JSON.stringify(names) !== JSON.stringify(mainIntegration ? MAIN_CHECK_NAMES : REQUIRED_CHECK_NAMES)) throw new Error('Required check names drifted from the publication contract.');
  const build = workflow.jobs['production-build'].steps;
  if (build.some(step => step.if === APPLICATION_CHANGED)) {
    const selection = build.find(step => step.id === 'application-change');
    const syntax = build.find(step => step.name === 'Validate Worker publisher shell syntax');
    if (!build.some(step => step.uses?.startsWith('actions/checkout@') && step.with?.['fetch-depth'] === 0)
        || !selection || selection.if !== undefined || selection['continue-on-error'] || selection.shell !== 'bash'
        || selection.env?.BASE_REVISION !== '${{ github.event.pull_request.base.sha }}'
        || selection.env?.HEAD_REVISION !== '${{ github.event.pull_request.head.sha }}'
        || !selection.run?.includes("['diff', '--name-only', '-z', base, head]")
        || !syntax || syntax.if !== undefined || syntax['continue-on-error'] || !syntax.run?.includes('bash -n')) {
      throw new Error('Workflow-only qualification requires the exact Git revision comparison and mandatory publisher shell syntax validation.');
    }
  }
  // The broad run's smoke has its own job; assertNodeRuntimeWorkflowContract checks it there.
  for (const command of ['npm run build', 'npm run typecheck:mcp', 'npm run validate:mcp-release', ...(mainIntegration ? [SMOKE_EACH_NODE] : [])]) {
    if (!build.some((step) => step.run?.split('\n').includes(command))) throw new Error(`Production checks omitted ${command}.`);
  }
  assertTestParts(workflow);
  const formal = workflow.jobs.lint.steps.filter((step) => step.run?.includes('check:formal'));
  const formalCommand = mainIntegration ? 'npm run check:formal -- --unless-released' : 'npm run check:formal';
  if (formal.length !== 1 || formal[0].run !== formalCommand || formal[0].if !== undefined || formal[0]['continue-on-error']) {
    throw new Error(`The lint job must check the TLA+ models with \`${formalCommand}\`: verify.yml may skip them only while they are unchanged since the last release, and verify-full.yml always checks them.`);
  }
  const mainTests = workflow.jobs[TEST_STAGES_IN_PARTS.test.job].steps;
  const isolation = mainTests.findIndex(step => step.name === 'Prepare real Linux MCP isolation image');
  const suite = mainTests.findIndex(step => step.run === partSteps('test').run);
  if (isolation < 0 || isolation >= suite || mainTests[isolation].if !== undefined
      || mainTests[isolation]['continue-on-error'] || mainTests[isolation].shell !== 'bash'
      || !mainTests[isolation].run?.includes('set -euo pipefail')
      || !mainTests[isolation].run?.includes('FLUJO_TEST_ISOLATION_IMAGE=$image')
      || !mainTests[isolation].run?.includes('unix:///var/run/docker.sock')
      || mainTests[suite].env?.FLUJO_RUN_ISOLATION_SOURCE_PROBE !== '1') {
    throw new Error('Main CI must prepare a real Linux Docker image and execute both MCP isolation probes.');
  }
  const preparation = mainTests[isolation].run;
  if (!preparation.includes("digest='sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392'")
      || !preparation.includes('for registry in node:22.23.4-bookworm-slim public.ecr.aws/docker/library/node:22.23.4-bookworm-slim; do')
      || !preparation.includes('for attempt in 1 2; do')
      || !preparation.includes('pull "$registry@$digest"')
      || !preparation.includes('test -n "$image_ref"')
      || !preparation.includes('image inspect "$image_ref"')
      || !preparation.includes('[[ "$image" =~ ^sha256:[a-f0-9]{64}$ ]]')) {
    throw new Error('Isolation pulls must retry bounded identical-digest mirrors and fail closed before publishing the inspected image identity.');
  }
  if (!mainIntegration) {
    assertDesktopSystemsJob(workflow);
    assertLinuxKeyringJob(workflow);
    assertContributorGuideJob(workflow);
    assertFirstUseJourneyJob(workflow);
    assertFeatureStepsJob(workflow);
    assertBrowserChecksJob(workflow);
    assertScriptedPilotJob(workflow);
    assertChatBurstLoadJob(workflow);
    assertBuildOnNode22Job(workflow);
    assertTestsOnNode22Job(workflow);
    assertProductionQualificationJobs(workflow);
  }
  const gate = workflow.jobs.verification;
  if (gate?.name !== 'verification' || gate.if !== (mainIntegration ? QUALIFICATION_IF : 'always()')
      || JSON.stringify(gate.needs) !== JSON.stringify(mainIntegration ? [...FULL_JOB_IDS, ...GATED_JOB_IDS] : [...FULL_JOB_IDS, ...GATED_JOB_IDS, ...BROAD_ONLY_JOB_IDS])
      || gate['continue-on-error'] || !gate.steps.some((step) => step.run?.includes('assertFullDependencyResults') && step.if === undefined && !step['continue-on-error'])) {
    throw new Error('The required verification check must evaluate every prerequisite even after failures.');
  }
}

export function assertWorkflowContract(workflows) {
  assertRequiredCheckWorkflow(workflows['verify.yml']);
  assertClosedPullRequestsEndTheirChecks(workflows[CLOSED_CHECKS_WORKFLOW], workflows['verify.yml']);
  for (const [name, workflow] of Object.entries(workflows)) {
    if (!['verify.yml', CLOSED_CHECKS_WORKFLOW].includes(name) && (Object.hasOwn(workflow.on ?? {}, 'pull_request') || Object.hasOwn(workflow.on ?? {}, 'pull_request_target'))) throw new Error('Only main integration verification may run on pull requests: ' + name);
  }
  const { 'verify-full.yml': full, ...other } = workflows;
  if (!full) throw new Error('Manual broad qualification is missing.');
  assertFullWorkflowContract(other, { mainIntegration: true });
  assertFullWorkflowContract({ ...other, 'verify.yml': full });
}
