/** @jest-environment ./jest.environment.jsdom.cjs */

import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import MonthGrid from '@/frontend/components/automations/plan/MonthGrid';
import { I18nProvider } from '@/frontend/contexts/I18nContext';

const show = (selected: Date, onSelectDate = jest.fn()) => {
  render(<I18nProvider><MonthGrid selectedDate={selected} today={new Date(2026, 9, 9, 12)} onSelectDate={onSelectDate} /></I18nProvider>);
  return onSelectDate;
};
const day = (name: string) => screen.getByRole('button', { name });
const press = (key: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });

it('is a grid of six whole weeks with full names, one stop for Tab, and starts at the chosen day', () => {
  show(new Date(2026, 9, 9, 12));
  const grid = screen.getByRole('grid', { name: 'October 2026' });
  expect(within(grid).getAllByRole('row')).toHaveLength(7);
  expect(within(grid).getAllByRole('columnheader')[0]).toHaveAccessibleName('Sunday');
  expect(grid.querySelectorAll('button[tabindex="0"]')).toHaveLength(1);
  expect(day('Friday, October 9, 2026')).toHaveFocus();
  expect(day('Friday, October 9, 2026')).toHaveAttribute('aria-current', 'date');
});

it('moves with the keyboard over months and leap days without choosing', () => {
  const onSelectDate = show(new Date(2027, 0, 31, 12));
  press('PageDown');
  expect(day('Sunday, February 28, 2027')).toHaveFocus();
  press('PageDown', { shiftKey: true });
  press('ArrowRight');
  expect(day('Tuesday, February 29, 2028')).toHaveFocus();
  press('Home');
  expect(day('Sunday, February 27, 2028')).toHaveFocus();
  press('ArrowLeft', { altKey: true });
  expect(day('Sunday, February 27, 2028')).toHaveFocus();
  expect(onSelectDate).not.toHaveBeenCalled();
  fireEvent.click(document.activeElement!);
  expect(onSelectDate.mock.calls[0][0].getDate()).toBe(27);
});

it('goes to another month with the buttons and keeps the focus there', () => {
  show(new Date(2026, 9, 9, 12));
  const next = screen.getByRole('button', { name: 'Next month' });
  next.focus();
  fireEvent.click(next);
  expect(screen.getByRole('grid', { name: 'November 2026' })).toBeInTheDocument();
  expect(next).toHaveFocus();
});
