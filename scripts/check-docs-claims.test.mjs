import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUDITED_FEATURES, PROJECT_STATUS, README, SECURITY, checkDeletionDocs, checkDocsClaims, checkPublishedLabels, checkRepository, checkUserDocReferences,
} from './check-docs-claims.mjs';

const readme = [
  '### AI models', 'Connect model connections.', '### Apps (MCP)', '### Agent Builder', 'Debugging and tool approvals.',
  '### Automations', 'An OpenAI-compatible API and an MCP proxy.',
  'Automations start work by itself.',
  'Questions and approvals wait for a person.',
  'Safe work continues after a restart.',
  'Several people can use one FLUJO after an administrator turns on sign-in.',
].join('\n');
const status = [
  'Automations start work by itself.',
  'Questions and approvals wait for a person.',
  'Safe work continues after a restart.',
  'Several people can use one FLUJO after an administrator turns on sign-in.',
].join('\n');
const good = { [README]: readme, [PROJECT_STATUS]: status, [SECURITY]: '# Security' };
const ids = (problems) => problems.map((problem) => `${problem.file}:${problem.id}`);

test('everything this repository publishes for people passes every check', async () => {
  const { problems, surfaces } = await checkRepository();
  assert.deepEqual(problems.map(({ detail }) => detail), []);
  assert.ok(surfaces > 50, `only ${surfaces} pages were read`);
});

test('a minimal honest set of pages passes', () => {
  assert.deepEqual(checkDocsClaims(good), []);
});

test('a page that calls a current part experimental fails', () => {
  const problems = checkDocsClaims({
    ...good,
    [PROJECT_STATUS]: `${status}\nAgents with memory are experimental.`,
  });
  assert.deepEqual(ids(problems), [`${PROJECT_STATUS}:stale-experimental`]);
  assert.match(problems[0].detail, /Describe what runs, waits and recovers/);
});

test('a page that says several people are unsupported fails', () => {
  const problems = checkDocsClaims({
    ...good,
    [README]: readme.replace(
      'Several people can use one FLUJO after an administrator turns on sign-in.',
      'Several users on one FLUJO are not supported yet.',
    ),
  });
  assert.deepEqual(ids(problems), [
    `${README}:stale-multi-user`,
    `${README}:missing-multi-user`,
  ]);
});

test('a claim without evidence fails with its line; a negated one passes', () => {
  const claimed = { ...good, [SECURITY]: '# Security\nFLUJO is secure by default.\nFLUJO is not production-ready for teams.' };
  const problems = checkDocsClaims(claimed);
  assert.deepEqual(ids(problems), [`${SECURITY}:claim-secure-by-default`]);
  assert.equal(problems[0].line, 2);
  assert.match(problems[0].detail, /SECURITY\.md:2 claims "secure by default"/);
});

test('dropping an audited feature from the README is reported as a scope cut', () => {
  const problems = checkDocsClaims({ ...good, [README]: readme.replace('An OpenAI-compatible API and an MCP proxy.', '') });
  assert.deepEqual(ids(problems), [`${README}:feature-openai-api`, `${README}:feature-mcp-proxy`]);
  assert.equal(AUDITED_FEATURES.length, 8);
});

test('a missing page is a problem, not a crash', () => {
  assert.deepEqual(ids(checkDocsClaims({ [README]: readme })), [`${PROJECT_STATUS}:missing-file`]);
});

test('delete documentation says no plan deletes now and a stale plan gets 409', () => {
  const files = {
    'apps.ts': 'DELETE answers 409 MCP_SERVER_IN_USE while an app is used.',
    'agents.md': 'While another place uses it, DELETE answers 409 FLOW_IN_USE.',
  };
  assert.deepEqual(checkDeletionDocs(files).map(({ id }) => id), ['stale-app-delete', 'stale-agent-delete']);
  assert.deepEqual(checkDeletionDocs({
    'apps.ts': 'Without a plan, DELETE moves it to trash now. A supplied plan that misses a use answers 409 MCP_SERVER_IN_USE.',
    'agents.md': 'Without a plan, DELETE moves it to trash now. A supplied plan that misses a use answers 409 FLOW_IN_USE.',
  }), []);
});

const references = {
  repositoryPaths: new Set(['bin/flujo.mjs', 'scripts/docs-pictures.mjs', 'docs/start-here/install.md']),
  packageName: 'flujo-ai',
  packageBins: new Set(['flujo']),
  appRoutes: new Set(['/models', '/settings']),
  packageScripts: new Set(['docs:pictures']),
  appWords: new Set(['AI models', 'Add an AI', 'Settings']),
  screenNames: new Set(['AI models', 'Apps', 'Settings']),
  screenWords: new Map([
    ['AI models', new Set(['AI models', 'Add an AI'])],
    ['Apps', new Set(['Apps', 'Add an app', 'Add the app at this address', 'Add', 'Works'])],
    ['Settings', new Set(['Settings'])],
  ]),
};

test('commands, paths, button names and screen names that exist pass', () => {
  const docs = {
    'docs/start.md': [
      '# Start',
      'Open **AI models** and choose **Add an AI**.',
      'Open [/settings](/settings).',
      '[Install](start-here/install.md).',
      '```sh',
      'node scripts/docs-pictures.mjs',
      'npm run docs:pictures',
      '```',
    ].join('\n'),
  };
  assert.deepEqual(checkUserDocReferences(docs, references), []);
});

test('a command whose script is gone fails with the line that fixes it', () => {
  const problems = checkUserDocReferences({
    'docs/start.md': '```sh\nnode scripts/old-pictures.mjs\nnpm run old:pictures\n```',
  }, references);
  assert.deepEqual(ids(problems), [
    'docs/start.md:missing-command-path',
    'docs/start.md:missing-npm-script',
  ]);
  assert.deepEqual(problems.map(({ line }) => line), [2, 3]);
});

test('settings before a command do not hide it, and many of them are read at once', () => {
  const problems = checkUserDocReferences({
    'docs/start.md': `\`\`\`sh\nPORT=1 NAME="two words" npm run old:pictures\n${'A=b '.repeat(5_000)}\n\`\`\``,
  }, references);
  assert.deepEqual(problems.map(({ id }) => id), ['missing-npm-script']);
});

test('a missing local path or app address fails', () => {
  const problems = checkUserDocReferences({
    'docs/start.md': '[Old guide](gone.md)\nOpen [/old-page](/old-page).',
  }, references);
  assert.deepEqual(ids(problems), [
    'docs/start.md:missing-local-path',
    'docs/start.md:missing-app-route',
  ]);
});

test('published Markdown and website instructions use exact words from the screen they open', () => {
  assert.deepEqual(checkPublishedLabels({
    'README.md': 'Open **Apps**, choose **Add an app**.',
    'githubpages/guide.html': 'Choose <strong>Apps</strong>, then <strong>Add the app at this address</strong>.',
  }, references), []);

  const problems = checkPublishedLabels({
    'README.md': 'Open **Apps**, choose **Add app**.',
    'githubpages/guide.html': 'Choose <strong>Apps</strong>, then <strong>Add app at an address</strong>.',
    'docs/start.md': 'A key from **Settings → Your keys** opens it.',
  }, references);
  assert.deepEqual(ids(problems), [
    'README.md:wrong-screen-label',
    'githubpages/guide.html:wrong-screen-label',
    'docs/start.md:wrong-screen-label',
  ]);
  assert.match(problems[0].detail, /Apps, but that screen says "Add an app"/);
  assert.match(problems[1].detail, /Apps, but that screen says "Add the app at this address"/);
});

test('an installed guide cannot tell people to use a source-checkout command', () => {
  const problems = checkUserDocReferences({
    'docs/start.md': 'Run `node bin/flujo.mjs users init anna`.',
  }, references);
  assert.deepEqual(ids(problems), ['docs/start.md:repository-local-command']);

  assert.deepEqual(checkUserDocReferences({
    'docs/start.md': [
      'Run `npx flujo-ai@latest users init anna` without installing FLUJO.',
      'After a global install, run `flujo users init anna`.',
      'From a source checkout, run `npm run users -- init anna`.',
    ].join('\n'),
  }, references), []);
});

test('the app-address journey follows the states the Apps screen presents', () => {
  const broken = checkPublishedLabels({
    'githubpages/guides/first-agent/index.html': [
      '<li>Choose <strong>Apps</strong> and <strong>Add an app</strong>.</li>',
      '<li>Choose <strong>Add the app at this address</strong> and paste the address.</li>',
      '<li>Choose <strong>Add</strong>, then wait for <strong>Works</strong>.</li>',
    ].join(''),
  }, references);
  assert.deepEqual(ids(broken), ['githubpages/guides/first-agent/index.html:wrong-app-address-journey']);

  assert.deepEqual(checkPublishedLabels({
    'githubpages/guides/first-agent/index.html': [
      '<li>Choose <strong>Apps</strong> and <strong>Add an app</strong>.</li>',
      '<li>Paste the address.</li>',
      '<li>After FLUJO recognizes it, choose <strong>Add the app at this address</strong>.</li>',
      '<li>Wait for <strong>Works</strong>.</li>',
    ].join(''),
  }, references), []);
});

test('shared behavior claims name the machine-sync exception and the program-created-chat default', () => {
  const files = {
    ...good,
    'src/frontend/i18n/catalogs/help.ts': 'Keep AIs, apps, agents and settings in step.',
    'docs/features/tool-approval.md': 'An existing chat keeps its saved choice.',
  };
  assert.deepEqual(ids(checkDocsClaims(files)), [
    'src/frontend/i18n/catalogs/help.ts:missing-agent-memory-sync-exception',
    'docs/features/tool-approval.md:missing-program-chat-default',
  ]);
});

test('a stale button or screen name fails', () => {
  const problems = checkUserDocReferences({
    'docs/start.md': 'Open **AI Setup** and choose **Create Persona**.',
  }, references);
  assert.deepEqual(ids(problems), [
    'docs/start.md:missing-screen-name',
    'docs/start.md:missing-app-word',
  ]);
});
