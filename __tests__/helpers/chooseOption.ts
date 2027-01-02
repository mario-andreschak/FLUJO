import { act, fireEvent, screen, within } from '@testing-library/react';

/** Opens the choice with this name and picks one of its options, also when they are read only then. */
export async function chooseOption(name: string | RegExp, option: string | RegExp): Promise<void> {
  fireEvent.mouseDown(await screen.findByRole('combobox', { name }));
  const picked = await within(await screen.findByRole('listbox')).findByRole('option', { name: option });
  await act(async () => { fireEvent.click(picked); });
}
