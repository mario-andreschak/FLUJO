#!/usr/bin/env node
// Keeps docs/feature-map/ in step with the pages in src/app (see .claude/skills/verify-flujo).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STEP_FILE_DIR, drivingBullets, parseEntryChecks, readStepFile } from './release-sweep/steps.mjs';
import { readWhatFlujoSays, stepsWithOldWords } from './step-words.mjs';

export const MAP_DIR = 'docs/feature-map';
export const SECTIONS = ['Sub-features', 'How to get to it (user POV)', 'Driving it with flujo-drive', 'Gotchas'];

/** Turns `src/app/<dirs>/page.tsx` paths into routes, dropping route groups such as `(marketing)`. */
export function pageRoutes(pageFiles) {
  return pageFiles
    .map((file) => file.split(/[\\/]/).slice(0, -1).filter((segment) => !/^\(.*\)$/.test(segment)))
    .map((segments) => `/${segments.join('/')}`)
    .sort();
}

export function parseEntry(content) {
  const lines = content.split(/\r?\n/);
  const routesLine = lines.find((line) => /^Routes:/.test(line));
  return {
    title: /^# \S/.test(lines[0] ?? '') ? lines[0].slice(2).trim() : undefined,
    routes: routesLine ? [...new Set([...routesLine.matchAll(/`([^`]+)`/g)].map((match) => match[1].split('?')[0]))] : [],
    sections: lines.filter((line) => line.startsWith('## ')).map((line) => line.slice(3).trim()),
  };
}

/**
 * @param {string[]} routes every page route in the app
 * @param {{ name: string, content: string }[]} entries feature map files other than README.md
 * @param {string} index the README.md content
 */
export function checkFeatureMap(routes, entries, index) {
  const problems = [];
  const owner = new Map();
  for (const { name, content } of entries) {
    const entry = parseEntry(content);
    const where = `${MAP_DIR}/${name}`;
    if (!entry.title) problems.push(`${where}: start with a "# Title" line.`);
    if (entry.routes.length === 0) problems.push(`${where}: add a "Routes:" line listing its pages in backticks.`);
    if (entry.sections.join('|') !== SECTIONS.join('|')) {
      problems.push(`${where}: use exactly these sections, in order: ${SECTIONS.map((section) => `"## ${section}"`).join(', ')}.`);
    }
    for (const route of entry.routes) {
      if (!routes.includes(route)) problems.push(`${where}: ${route} is not a page in src/app. Fix or remove it.`);
      else if (owner.has(route)) problems.push(`${where}: ${route} is already covered by ${owner.get(route)}.`);
      else owner.set(route, where);
    }
    if (!index.includes(`(${name})`) && !index.includes(`(./${name})`)) problems.push(`${MAP_DIR}/README.md: link ${name} in the feature list.`);
  }
  for (const route of routes) {
    if (!owner.has(route)) problems.push(`${route} has no feature map entry. Add it to a file in ${MAP_DIR}/ (see the skill verify-flujo).`);
  }
  return problems;
}

/**
 * Step files in docs/feature-map/steps/ run only through the bullet that names them: the release sweep
 * and `npm run journey:feature-steps` find them there. So every file is named by exactly one bullet,
 * every named file exists, and its steps are valid flujo-drive steps.
 * @param {{ name: string, content: string }[]} entries
 * @param {string[]} stepFiles file names in the steps folder
 * @param {(file: string) => unknown} readSteps reads and validates one named file, throwing what is wrong
 */
export function checkStepFiles(entries, stepFiles, readSteps) {
  const problems = [];
  const namedBy = new Map();
  for (const { name, content } of entries) {
    for (const check of parseEntryChecks(name, content).checks) {
      if (!check.stepFile) continue;
      const file = path.posix.basename(check.stepFile);
      namedBy.set(file, [...(namedBy.get(file) ?? []), `${MAP_DIR}/${name} ("${check.label}")`]);
    }
  }
  for (const [file, bullets] of namedBy) {
    if (bullets.length > 1) problems.push(`${STEP_FILE_DIR}/${file} is named by ${bullets.join(' and ')}. Give each bullet its own step file.`);
    try {
      readSteps(`${STEP_FILE_DIR}/${file}`);
    } catch (error) {
      problems.push(`${bullets[0]}: ${error.message}`);
    }
  }
  for (const file of stepFiles) {
    if (!namedBy.has(file)) {
      problems.push(`${STEP_FILE_DIR}/${file} is not named by any "Driving it with flujo-drive" bullet, so nothing runs it. `
        + `Name it in a bullet as \`node scripts/flujo-drive.mjs steps /<route> --file ${STEP_FILE_DIR}/${file}\`, or delete it.`);
    }
  }
  return problems;
}

/** Only a browser runs the step files, long after a text was changed. So their words are compared with the texts here. */
export function checkStepWords(stepFiles, readSteps, says) {
  return stepFiles.flatMap((file) => stepsWithOldWords(readSteps(`${STEP_FILE_DIR}/${file}`), says)
    .map(({ step, words }) => `${STEP_FILE_DIR}/${file}, step ${step}: FLUJO nowhere says "${words}". Write the words the page shows now. `
      + 'When they come from the data the step works with, or from several texts beside each other, add "isNotOneText": true to the step.'));
}

/** Every entry keeps at least one step the release sweep can run, so the sweep never skips a page without anyone noticing. */
export function checkSweepCoverage(entries, readSteps) {
  return entries
    .filter(({ name, content }) => !parseEntryChecks(name, content, { readSteps }).checks.some((check) => check.status === 'auto'))
    .map(({ name }) => `${MAP_DIR}/${name}: the release sweep cannot run any of its driving steps. Write at least one as `
      + `\`node scripts/flujo-drive.mjs open <route>\` (see "Steps the release sweep can run" in ${MAP_DIR}/README.md).`);
}

const CONDITIONAL_ASIDE = /^- \*\*(.+?)\*\*\s*\(\s*((?:only|requires?|if|when|unless)\b[^)]*)\)/i;

/**
 * The release sweep skips a driving step only when "(needs …)" follows its bold label; any other
 * wording of a condition ("only on …", "when …") lets the sweep run it on a fresh instance and fail.
 */
export function checkConditionalSteps(entries) {
  return entries.flatMap(({ name, content }) => drivingBullets(content).bullets.flatMap((bullet) => {
    const match = CONDITIONAL_ASIDE.exec(bullet.trim());
    return match ? [`${MAP_DIR}/${name} ("${match[1].replace(/:$/, '')}"): "(${match[2].trim()})" says when this step works, `
      + 'but the release sweep only skips steps marked "(needs …)", so it runs this one on a fresh instance. '
      + 'Start the parentheses with "needs" and name what it needs, for example "(needs a FLUJO started with the FACTORY settings)".'] : [];
  }));
}

export function findPages(directory, prefix = '') {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory() && relative !== 'api' && !entry.name.startsWith('_')) found.push(...findPages(path.join(directory, entry.name), relative));
    else if (entry.isFile() && /^page\.(?:tsx|jsx|ts|js)$/.test(entry.name)) found.push(relative);
  }
  return found;
}

export function run({ cwd = process.cwd(), log = console.log, error = console.error } = {}) {
  const routes = pageRoutes(findPages(path.join(cwd, 'src/app')));
  const mapDir = path.join(cwd, MAP_DIR);
  const names = readdirSync(mapDir).filter((name) => name.endsWith('.md') && name !== 'README.md').sort();
  const entries = names.map((name) => ({ name, content: readFileSync(path.join(mapDir, name), 'utf8') }));
  const stepFiles = existsSync(path.join(mapDir, 'steps')) ? readdirSync(path.join(mapDir, 'steps')).filter((name) => name.endsWith('.json')) : [];
  const readSteps = (file) => readStepFile(mapDir, file);
  const stepProblems = checkStepFiles(entries, stepFiles, readSteps);
  const problems = [
    ...checkFeatureMap(routes, entries, readFileSync(path.join(mapDir, 'README.md'), 'utf8')),
    ...checkConditionalSteps(entries),
    ...stepProblems,
    ...(stepProblems.length ? [] : [...checkSweepCoverage(entries, readSteps), ...checkStepWords(stepFiles, readSteps, readWhatFlujoSays(cwd))]),
  ];
  if (problems.length) {
    error(['The feature map is out of step with the app:', ...problems.map((problem) => `  ${problem}`)].join('\n'));
    return 1;
  }
  log(`Feature map covers all ${routes.length} pages in ${entries.length} entries.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run();
}
