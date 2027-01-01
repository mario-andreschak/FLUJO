import assert from 'node:assert/strict';
import test from 'node:test';
import { findKeptTestFolders, findMissingScriptFiles, findNamesThatDifferInCase, findProblems, findPublishedMediaReferences } from './check-repo-hygiene.mjs';

const files = (...paths) => paths.map((file, index) => ({ path: file, blob: `blob${index}` }));
const everywhere = () => true;

test('published media, product guides and source pass', () => {
  assert.deepEqual(findProblems(files('docs/images/readme/chat.png', 'public/mcp-icons/a.png', 'src/app/icon.png', 'docs/features/mcp.md', 'src/backend/handoff.ts'), everywhere), []);
});

test('run records, test output folders and handovers are flagged', () => {
  const found = findProblems(files('dev.log', 'soak-artifacts/day1.json', 'reports/jest-results.json', 'notes/HANDOVER-2026-11.md', 'docs/session-handover.md'), everywhere);
  assert.deepEqual(found.map(({ file }) => file), ['dev.log', 'soak-artifacts/day1.json', 'reports/jest-results.json', 'notes/HANDOVER-2026-11.md', 'docs/session-handover.md']);
});

test('product files that mention handoffs are not handovers', () => {
  assert.deepEqual(findProblems(files('docs/features/flow-handoff.md', '__tests__/shared/handoffPrompt.test.ts'), everywhere), []);
});

test('proof screenshots outside the media folders are flagged', () => {
  const [problem] = findProblems(files('evidence/run-4/after.png'), everywhere);
  assert.match(problem.problem, /outside/);
});

test('media that no page uses is flagged unless listed as known debt', () => {
  const unused = () => false;
  assert.equal(findProblems(files('docs/images/old.png'), unused).length, 1);
  assert.deepEqual(findProblems(files('docs/images/old.png'), unused, { unreferencedMedia: ['docs/images/old.png'] }), []);
});

test('published screenshot references are matched by their full repository path', () => {
  const references = findPublishedMediaReferences([
    { path: 'docs/guide.md', text: '![Current](../githubpages/assets/screens/chat.png)' },
    { path: 'githubpages/index.html', text: '<img src="img/chat.png"> const cards = [{ id: 7, img: "img/usage.png" }]; case "img/old.png": return "img/old.png";' },
  ]);
  assert.equal(references.has('githubpages/assets/screens/chat.png'), true);
  assert.equal(references.has('githubpages/img/chat.png'), true);
  assert.equal(references.has('githubpages/img/usage.png'), true);
  assert.equal(references.has('githubpages/img/old.png'), false);
  assert.equal(references.has('docs/images/chat.png'), false);
});

test('fixed debt must be removed from the list', () => {
  const [gone] = findProblems(files(), everywhere, { unreferencedMedia: ['docs/images/old.png'] });
  assert.match(gone.problem, /remove it from/);
  const [used] = findProblems(files('docs/images/old.png'), everywhere, { unreferencedMedia: ['docs/images/old.png'] });
  assert.match(used.problem, /remove it from/);
});

test('identical copies of a media file are flagged', () => {
  const found = findProblems([{ path: 'docs/images/a.png', blob: 'same' }, { path: 'githubpages/img/a-copy.png', blob: 'same' }], everywhere);
  assert.deepEqual(found.map(({ file }) => file), ['githubpages/img/a-copy.png']);
});

test('package.json scripts may only run files the repository has', () => {
  const tracked = new Set(['scripts/run.mjs', 'tooling/rules.test.mjs', 'scripts/sequencer.cjs']);
  const found = findMissingScriptFiles({
    ok: 'node scripts/run.mjs --out x && node --test tooling/rules.test.mjs',
    jest: 'node scripts/run.mjs --testSequencer=./scripts/sequencer.cjs',
    gone: 'node scripts/check-gone.mjs',
    later: 'npm run ok && node scripts/also-gone.cjs --flag',
    config: 'playwright test --config=playwright.features.config.mjs',
  }, (file) => tracked.has(file));
  assert.deepEqual(found.map(({ problem }) => problem.match(/runs (\S+),/)[1]), ['scripts/check-gone.mjs', 'scripts/also-gone.cjs']);
  assert.match(found[0].problem, /"gone" script/);
});

test('two code files whose names differ only in capital letters are flagged', () => {
  const found = findNamesThatDifferInCase(['src/Docs/ApiReference.tsx', 'src/Docs/apiReference.ts', 'src/docs/openApi.ts', 'src/a/use.ts', 'src/a/use.json', 'src/b/Use.ts', 'README.md', 'readme.png']);
  assert.deepEqual(found.map(({ file }) => file), ['src/Docs/apiReference.ts']);
  assert.match(found[0].problem, /src\/Docs\/ApiReference\.tsx/);
});

test('a script test that keeps its temp folder is flagged', () => {
  const make = "const folder = mkdtempSync(path.join(os.tmpdir(), 'flujo-x-'));";
  const found = findKeptTestFolders([
    { path: 'scripts/kept.test.mjs', text: make },
    { path: 'scripts/removed.test.mjs', text: `${make}\nafter(() => rmSync(folder, { recursive: true }));` },
    { path: 'scripts/removed-with-patience.test.mjs', text: `${make}\nafter(() => removeFolder(folder));` },
    { path: 'scripts/tool.mjs', text: make },
  ]);
  assert.deepEqual(found.map(({ file }) => file), ['scripts/kept.test.mjs']);
});
