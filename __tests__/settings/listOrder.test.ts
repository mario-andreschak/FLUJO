import { listOrderFrom } from '@/shared/types/listOrder';

it('takes an order with every id once, and only real folder names', () => {
  expect(listOrderFrom({ order: ['b', 'a', 'b'], folders: { a: ' Work ', b: '' } })).toEqual({ order: ['b', 'a'], folders: { a: 'Work' } });
  expect(listOrderFrom({ order: ['a'] })).toEqual({ order: ['a'] });
});

it.each([[{}], [{ order: 'a' }], [{ order: [1] }], [{ order: [], folders: [] }], [null]])('takes no order from %j', value => {
  expect(listOrderFrom(value)).toBeUndefined();
});
