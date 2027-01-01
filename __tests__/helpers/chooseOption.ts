import { act, fireEvent, screen, within } from '@testing-library/react';

/** Opens the choice with this name and picks one of its options. */
export async function chooseOption(name: string | RegExp, option: string | RegExp): Promise<void> {
  fireEvent.mouseDown(screen.getByRole('combobox', { name }));
  const options = await screen.findByRole('listbox');
  await act(async () => { fireEvent.click(within(options).getByRole('option', { name: option })); });
}
