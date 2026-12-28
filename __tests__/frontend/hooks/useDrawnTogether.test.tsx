/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, renderHook } from '@testing-library/react';
import { useDrawnTogether } from '@/frontend/hooks/useDrawnTogether';

interface Read { rows: boolean; states: boolean }

const drawn = (at: Read) => renderHook(({ rows, states }: Read) => useDrawnTogether(rows, states), { initialProps: at });

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('draws at once what is known already', () => {
  expect(drawn({ rows: true, states: true }).result.current).toBe(true);
});

it('draws the rows together with what comes a moment later', () => {
  const page = drawn({ rows: false, states: false });
  page.rerender({ rows: true, states: false });
  expect(page.result.current).toBe(false);
  act(() => { jest.advanceTimersByTime(100); });
  page.rerender({ rows: true, states: true });
  expect(page.result.current).toBe(true);
});

it('never keeps the rows back for long', () => {
  const page = drawn({ rows: true, states: false });
  act(() => { jest.advanceTimersByTime(400); });
  expect(page.result.current).toBe(true);
});

it('waits for the rows as long as they take', () => {
  const page = drawn({ rows: false, states: true });
  act(() => { jest.advanceTimersByTime(60_000); });
  expect(page.result.current).toBe(false);
});

it('stays drawn when something is read again', () => {
  const page = drawn({ rows: true, states: true });
  page.rerender({ rows: true, states: false });
  expect(page.result.current).toBe(true);
});
