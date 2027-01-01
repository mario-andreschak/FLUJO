import { nextTurn } from '../helpers/waitFor';

afterEach(() => { jest.restoreAllMocks(); });

it('begins on December 30, 2026, whatever the computer says, and time goes on', async () => {
  const began = Date.now();
  expect(new Date().toISOString()).toMatch(/^2026-12-30T12:/);
  while (Date.now() === began) await nextTurn();
  expect(new Date().getTime()).toBeGreaterThan(began);
});

it('is an ordinary calendar for everything else', () => {
  expect(new Date('2030-05-04T08:00:00Z').toISOString()).toBe('2030-05-04T08:00:00.000Z');
  expect(new Date(2026, 4, 3).getMonth()).toBe(4);
  expect(new Date()).toBeInstanceOf(Date);
  expect(Date.UTC(2026, 0, 1)).toBe(Date.parse('2026-01-01T00:00:00Z'));
  expect(Date()).toContain('2026');
  jest.spyOn(Date, 'now').mockReturnValue(5);
  expect(Date.now()).toBe(5);
});
