import assert from 'node:assert/strict';
import test from 'node:test';
import { checkConditionalSteps, checkFeatureMap, checkStepFiles, checkStepWords, findPages, pageRoutes, parseEntry, SECTIONS } from './check-feature-map.mjs';
import { englishTexts } from './step-words.mjs';

const entry = (title, routes, sections = SECTIONS) => [
  `# ${title}`,
  '',
  `Routes: ${routes.map((route) => `\`${route}\``).join(', ')}`,
  '',
  'What a user can do here.',
  ...sections.flatMap((section) => ['', `## ${section}`, '', '- item']),
].join('\n');

test('page files become routes, without route groups', () => {
  assert.deepEqual(pageRoutes(['page.tsx', 'flows/page.tsx', 'roles/[roleId]/edit/page.tsx', '(marketing)/about/page.tsx']), [
    '/', '/about', '/flows', '/roles/[roleId]/edit',
  ]);
});

test('a page below another page may be called api', () => {
  assert.ok(pageRoutes(findPages('src/app')).includes('/docs/api'));
});

test('an entry is parsed into its title, routes and sections', () => {
  assert.deepEqual(parseEntry(entry('Roles', ['/roles', '/roles/[roleId]'])), {
    title: 'Roles',
    routes: ['/roles', '/roles/[roleId]'],
    sections: SECTIONS,
  });
});

test('address variants with a query count as their page', () => {
  assert.deepEqual(parseEntry(entry('AI models', ['/models', '/models?add=1', '/models?edit=<id>'])).routes, ['/models']);
});

test('a complete map passes', () => {
  const entries = [{ name: 'home.md', content: entry('Home', ['/']) }, { name: 'agents.md', content: entry('Agents', ['/flows']) }];
  assert.deepEqual(checkFeatureMap(['/', '/flows'], entries, '- [Home](home.md)\n- [Agents](./agents.md)'), []);
});

test('a new page without an entry fails with a fix', () => {
  const [problem] = checkFeatureMap(['/', '/new-page'], [{ name: 'home.md', content: entry('Home', ['/']) }], '(home.md)');
  assert.match(problem, /\/new-page has no feature map entry/);
});

test('stale routes, duplicates, missing links and wrong sections fail', () => {
  const problems = checkFeatureMap(['/', '/flows'], [
    { name: 'home.md', content: entry('Home', ['/', '/gone']) },
    { name: 'agents.md', content: entry('Agents', ['/flows', '/'], ['Sub-features', 'Gotchas']) },
  ], '(home.md)');
  assert.ok(problems.some((problem) => /\/gone is not a page/.test(problem)));
  assert.ok(problems.some((problem) => /\/ is already covered by docs\/feature-map\/home\.md/.test(problem)));
  assert.ok(problems.some((problem) => /use exactly these sections/.test(problem)));
  assert.ok(problems.some((problem) => /link agents\.md/.test(problem)));
});

test('step files run only through the one bullet that names them, and must be valid', () => {
  const driving = (...bullets) => entry('Apps', ['/mcp']).replace('## Driving it with flujo-drive\n\n- item', ['## Driving it with flujo-drive', '', ...bullets].join('\n'));
  const named = (label, file) => `- **${label}**: \`node scripts/flujo-drive.mjs steps /mcp --file docs/feature-map/steps/${file}\` → "Done".`;
  const valid = () => [{ do: 'click', role: 'button', name: 'Go' }];
  assert.deepEqual(checkStepFiles([{ name: 'apps.md', content: driving(named('Drop', 'drop.json')) }], ['drop.json'], valid), []);
  const [unnamed] = checkStepFiles([{ name: 'apps.md', content: driving() }], ['drop.json'], valid);
  assert.match(unnamed, /drop\.json is not named by any "Driving it with flujo-drive" bullet, so nothing runs it/);
  const twice = checkStepFiles([{ name: 'apps.md', content: driving(named('One', 'drop.json'), named('Two', 'drop.json')) }], ['drop.json'], valid);
  assert.match(twice.join('\n'), /is named by .*\("One"\) and .*\("Two"\)/);
  const broken = checkStepFiles([{ name: 'apps.md', content: driving(named('Drop', 'gone.json')) }], [], () => { throw new Error('the step file does not exist'); });
  assert.match(broken.join('\n'), /apps\.md \("Drop"\): the step file does not exist/);
});

const drivingEntry = (bullet) => [
  '# Waves', '', 'Routes: `/waves`', '', 'One page.', '',
  '## Driving it with flujo-drive', '', bullet, '', '## Gotchas', '', '- None.',
].join('\n');

test('a driving step that works only under a condition must say "(needs …)", or the release sweep runs it anyway', () => {
  const conditional = drivingEntry('- **Check the FACTORY view** (only on an instance started with the FACTORY settings): `node scripts/flujo-drive.mjs click /waves --role button --name "FACTORY swarm"`.');
  const [problem, ...rest] = checkConditionalSteps([{ name: 'waves.md', content: conditional }]);
  assert.deepEqual(rest, []);
  assert.match(problem, /waves\.md \("Check the FACTORY view"\)/);
  assert.match(problem, /\(needs …\)/);
  const marked = drivingEntry('- **Check the FACTORY view** (needs a FLUJO started with the FACTORY settings): `node scripts/flujo-drive.mjs click /waves --role button --name "FACTORY swarm"`.');
  const note = drivingEntry('- **Build and save** (one session, because a draft is lost between commands): `node scripts/flujo-drive.mjs open /waves`.');
  assert.deepEqual(checkConditionalSteps([{ name: 'waves.md', content: marked }, { name: 'other.md', content: note }]), []);
});

test('"when" and "requires" asides are caught too, and the fix names the "(needs …)" form', () => {
  for (const aside of ['when online', 'requires a model']) {
    const [problem] = checkConditionalSteps([{ name: 'waves.md', content: drivingEntry(`- **Look** (${aside}): open the page.`) }]);
    assert.ok(problem.includes(`"(${aside})"`), problem);
    assert.match(problem, /Start the parentheses with "needs"/);
  }
});

test('a step that looks for words FLUJO does not say any more is named', () => {
  const catalog = `
  'proof.after': ['Checked on new examples: {count}. It was worse in none of them.', 'Comprobada: {count}.'],
  'box.more': ["More for {name}", 'Más de {name}'],
  'box.dont': ['Don\\'t ask', 'No preguntar'],
`;
  const says = { texts: englishTexts(catalog), code: "const SAMPLE = 'Weather package';" };
  const words = (...steps) => checkStepWords(['some.json'], () => steps, says);
  assert.deepEqual(words(
    { do: 'expect-text', text: 'Checked on new examples: 1.' },
    { do: 'click', role: 'button', name: 'More for Weather package' },
    { do: 'click', role: 'radio', name: "Don't ask" },
    { do: 'fill', label: 'Weather', value: 'Rain today' },
    { do: 'expect-text', text: 'Rain today' },
    { do: 'expect-text', text: 'The tool answered', isNotOneText: true },
  ), []);
  for (const text of ['It was checked on new examples: 1.', 'More for Unknown thing', 'Comprobada: 1.']) {
    const [problem, ...others] = words({ do: 'shot', out: 'a.png' }, { do: 'expect-text', text });
    assert.ok(problem.startsWith(`docs/feature-map/steps/some.json, step 2: FLUJO nowhere says "${text}".`), problem);
    assert.deepEqual(others, []);
  }
});
