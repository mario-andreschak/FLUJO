import { fireEvent, screen, within } from '@testing-library/react';

/** Opens the words of the program behind every "Details" in this part of the page. */
export async function showDetails(part?: HTMLElement): Promise<void> {
  const view = part ? within(part) : screen;
  for (const button of await view.findAllByRole('button', { name: 'Details', expanded: false })) fireEvent.click(button);
}
