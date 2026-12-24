import { sectionsOf, type ListView } from '@/frontend/components/automations/page/automationOrder';
import { entry, minutesAgo, run } from './automations';

const entries = [
  entry('b', { createdAt: minutesAgo(1) }, { lastRun: run('1', { firedAt: minutesAgo(5) }) }),
  entry('a10', { folder: 'Work' }, { lastRun: run('2', { firedAt: minutesAgo(3) }) }),
  entry('a9', { folder: 'Work', favorite: true, trigger: { type: 'webhook', token: '' } }),
  entry('Z', { favorite: true, enabled: false }),
  entry('c', { folder: 'home' }, { status: { running: true } }),
  entry('d', {}, { lastRun: run('3', { status: 'error', firedAt: minutesAgo(9) }) }),
];
const shown = (view: ListView) => sectionsOf(entries, view, { stateName: state => state, startName: type => type })
  .map(({ title, entries: found }) => [title, ...found.map(({ execution }) => execution.id)]);

it('puts starred ones first, then the others, then the folders by name', () => {
  expect(shown('all')).toEqual([[undefined, 'Z', 'b', 'd'], ['home', 'c'], ['Work', 'a9', 'a10']]);
});

it('orders by name, last run and age without headings', () => {
  expect(shown('name')).toEqual([[undefined, 'a9', 'a10', 'b', 'c', 'd', 'Z']]);
  expect(shown('recent')[0].slice(1, 4)).toEqual(['a10', 'b', 'd']);
  expect(shown('newest')[0][1]).toBe('b');
});

it('groups by state with what needs a look first, and by what starts them', () => {
  expect(shown('state')).toEqual([['problem', 'd'], ['working', 'c'], ['on', 'a9', 'a10', 'b'], ['off', 'Z']]);
  expect(shown('start').map(([title]) => title)).toEqual(['schedule', 'webhook']);
});
