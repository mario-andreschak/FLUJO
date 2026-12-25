import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { validateSteps } from '../flujo-drive.mjs';
import { STUB_FINAL_PREFIX } from '../first-journey/stub-model.mjs';
import { journeyPeople, main, teamStages, turnsOf } from './run.mjs';

const stepsOf = (stage) => turnsOf(stage).map(([, does]) => does).filter(Array.isArray);

test('the team journey covers what a person checked by hand, in order', () => {
  const stages = teamStages(journeyPeople('abc123'));
  assert.deepEqual(stages.map((stage) => stage.id), [
    'anna-turns-on-sign-in', 'anna-adds-ben', 'ben-signs-in', 'anna-makes-team', 'anna-builds-team-agent', 'ben-opens-team-workspace', 'both-open-the-agent',
    'both-change-it', 'same-text', 'history-and-restore', 'ben-copies-into-team', 'ben-reads-who-can-start-flujo', 'ben-asks-flujo', 'ben-presses-what-is-offered',
    'ben-becomes-a-viewer-while-writing', 'ben-is-removed-while-writing', 'ben-is-turned-off-while-writing', 'ben-looks-at-every-page', 'anna-removes-ben', 'ben-is-cut-off', 'anna-turns-off-sign-in',
  ]);
  for (const stage of stages) {
    for (const steps of stepsOf(stage)) assert.doesNotThrow(() => validateSteps(steps), stage.id);
  }
});

/** Texts the page puts together from several of its own, with those parts. */
const PUT_TOGETHER = {
  'agent step Saved': ['agent step', 'Saved'],
  'Saved a change (newest)': ['Saved a change', '• (newest)'],
  'Brought back an older version (newest)': ['Brought back an older version', '• (newest)'],
  'Copy to a team workspace: •': ['Copy to a team workspace'],
  'Who answers: •': ['Who answers'],
  '• • Member': ['Member'],
  // The answer of the stand-in AI, not a text of the app.
  [STUB_FINAL_PREFIX]: [],
};

test('every text the journey looks for is one the app shows', () => {
  const frontend = new URL('../../src/frontend/', import.meta.url);
  const catalogs = readdirSync(new URL('i18n/catalogs/', frontend)).map((file) => `i18n/catalogs/${file}`);
  const texts = ['i18n/messages.ts', ...catalogs].flatMap((file) => [...readFileSync(new URL(file, frontend), 'utf8').matchAll(/["'][\w.]+["']: \[(["'])((?:\\.|(?!\1).)*)\1/g)].map((match) => match[2]));
  assert.ok(texts.length > 1_000, 'the English texts of the app were read');
  const editing = readFileSync(new URL('components/shared/sharedEditing/EditingNotice.tsx', frontend), 'utf8').match(/\} (editing this too\.)/)?.[1];
  const shown = [...texts.map((text) => text.replaceAll("\\'", "'").replace(/\{[^{}]+\}/g, '•')), `• is ${editing}`];
  const people = journeyPeople('abc123');
  const stages = teamStages(people).flatMap((stage) => stepsOf(stage).flat().map((step) => ({ id: stage.id, step })));
  const typed = [...Object.values(people).flatMap((value) => (typeof value === 'string' ? [value] : Object.values(value))),
    ...stages.filter(({ step }) => step.do === 'fill').map(({ step }) => step.value)].sort((a, b) => b.length - a.length);
  const known = (text) => {
    const pattern = typed.reduce((rest, value) => rest.replaceAll(value, '•'), text);
    return (PUT_TOGETHER[pattern] ?? [pattern]).every((part) => shown.some((english) => english.includes(part)));
  };
  const unknown = stages.flatMap(({ id, step }) => [step.text, step.name, step.label, step.within?.name].filter((text) => text && !known(text)).map((text) => `${id}: ${text}`));
  assert.deepEqual([...new Set(unknown)], [], 'the app says something else now (src/frontend/i18n): use its new words in scripts/multi-user-journey/run.mjs');
});

test('every run makes its own names and passwords, and the passwords never repeat', () => {
  const first = journeyPeople();
  const second = journeyPeople();
  assert.notEqual(first.anna.password, second.anna.password);
  assert.notEqual(first.workspace, second.workspace);
  assert.ok(first.anna.password.length >= 15, 'FLUJO asks for at least 15 characters');
});

test('prints help without starting anything', async () => {
  const lines = [];
  assert.equal(await main(['--help'], (line) => lines.push(line)), 0);
  assert.match(lines.join('\n'), /npm run\s+build/);
});
