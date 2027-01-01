import { automationLens } from '@/frontend/components/automations/page/automationOrder';
import { shownIn, t } from '../list/shownIn';
import { entry, minutesAgo, run } from './automations';

const entries = [
  entry('b', { createdAt: minutesAgo(1) }, { lastRun: run('1', { firedAt: minutesAgo(5) }) }),
  entry('a10', { folder: 'Work' }, { lastRun: run('2', { firedAt: minutesAgo(3) }) }),
  entry('a9', { folder: 'Work', favorite: true, trigger: { type: 'webhook', token: '' } }),
  entry('Z', { favorite: true, enabled: false }),
  entry('c', { folder: 'home' }, { status: { running: true } }),
  entry('d', {}, { lastRun: run('3', { status: 'error', firedAt: minutesAgo(9) }) }),
];
const lens = automationLens(t, { whenOf: () => '', whomOf: () => undefined });
const shown = (look: { sort?: string; group?: string } = {}) => shownIn({ ...lens, nameOf: lens.idOf }, entries, look);
const inOne = (sort: string) => shown({ sort, group: 'none' })[0].slice(1);

it('puts starred ones first, then the others, then the folders by name', () => {
  expect(shown()).toEqual([[undefined, 'Z', 'b', 'd'], ['home', 'c'], ['Work', 'a9', 'a10']]);
});

it('orders by name, last run and age without headings', () => {
  expect(inOne('name')).toEqual(['a9', 'a10', 'b', 'c', 'd', 'Z']);
  expect(inOne('used').slice(0, 3)).toEqual(['a10', 'b', 'd']);
  expect(inOne('newest')[0]).toBe('b');
});

it('counts the run that goes on now as the last one', () => {
  const now = entry('now', {}, { lastRun: run('4', { firedAt: minutesAgo(90) }), now: [{ runId: '5', since: minutesAgo(1) }] });
  expect(shownIn({ ...lens, nameOf: lens.idOf }, [...entries, now], { sort: 'used', group: 'none' })[0][1]).toBe('now');
});

it('groups by state with what needs a look first, and by what starts them', () => {
  expect(shown({ group: 'state' })).toEqual([['Need a look', 'd'], ['Working', 'c'], ['Switched on', 'a9', 'a10', 'b'], ['Switched off', 'Z']]);
  expect(shown({ group: 'start' }).map(([title]) => title)).toEqual(['At a set time', 'Other programs']);
});
