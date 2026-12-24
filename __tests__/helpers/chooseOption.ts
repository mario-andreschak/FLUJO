import { fireEvent, screen, within } from '@testing-library/react';

/** Opens the choice with this name and picks one of its options. */
export function chooseOption(name: string | RegExp, option: string | RegExp): void {
  fireEvent.mouseDown(screen.getByRole('combobox', { name }));
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }));
}
