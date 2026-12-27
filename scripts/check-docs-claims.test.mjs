import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUDITED_FEATURES, PROJECT_STATUS, README, SECURITY, checkDeletionDocs, checkDocsClaims, checkPublishedLabels, checkUserDocReferences,
  readClaimFiles,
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

test('the docs of the working tree pass', async () => {
  assert.deepEqual(checkDocsClaims(await readClaimFiles()), []);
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
  repositoryPaths: new Set(['scripts/docs-pictures.mjs', 'docs/start-here/install.md']),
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
  }, references);
  assert.deepEqual(ids(problems), [
    'README.md:wrong-screen-label',
    'githubpages/guide.html:wrong-screen-label',
  ]);
  assert.match(problems[0].detail, /Apps, but that screen says "Add an app"/);
  assert.match(problems[1].detail, /Apps, but that screen says "Add the app at this address"/);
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
