import { rowsOf, valuesInLines, valuesOf, withPasted, type ValueRow } from '@/frontend/components/shared/values/valuesInRows';

const empty: ValueRow = { id: 'new', name: '', value: '', isSecret: false };

it.each([
  ['lines of a guide', 'A_KEY=one\nB=two = three', [['A_KEY', 'one'], ['B', 'two = three']]],
  ['an .env file with remarks, quotes and empty lines', '# mine\r\nA="one"\r\n\r\nexport B=\'two\'', [['A', 'one'], ['B', 'two']]],
])('reads %s', (_what, text, expected) => {
  expect(valuesInLines(text, 'env')).toEqual(expected);
});

it('reads headers', () => {
  expect(valuesInLines('Authorization: Bearer a:b\nX-Team: red', 'headers')).toEqual([['Authorization', 'Bearer a:b'], ['X-Team', 'red']]);
});

it.each([['one value', 'A=one'], ['a key of several lines', '-----BEGIN KEY-----\nabc=\n-----END KEY-----'], ['a text', 'Dear team,\nthe plan = good']])('leaves %s to the field it was pasted into', (_what, text) => {
  expect(valuesInLines(text, 'env')).toBeUndefined();
});

it('makes a row for each new name in the place of the empty one', () => {
  const rows = withPasted([...rowsOf({ KEPT: 'x' }, 'env'), empty], empty, [['A_KEY', 'one'], ['B', 'two']], 'env', true);
  expect(rows.map(({ name, value, isSecret }) => [name, value, isSecret])).toEqual([['KEPT', 'x', false], ['A_KEY', 'one', true], ['B', 'two', false]]);
});

it('fills the rows that have the name, also one that stood for a stored secret', () => {
  const rows = rowsOf({ A_KEY: { value: 'encrypted:x', metadata: { isSecret: true } }, B: '' }, 'env');
  expect(valuesOf(withPasted(rows, rows[1], [['A_KEY', 'new'], ['B', 'two']], 'env', true))).toMatchObject({ A_KEY: { value: 'new' }, B: { value: 'two' } });
});

it('adds no name where only known values can be filled in', () => {
  const rows = rowsOf({ A: '' }, 'env');
  expect(withPasted(rows, rows[0], [['A', 'one'], ['B', 'two']], 'env', false).map(({ name }) => name)).toEqual(['A']);
});
