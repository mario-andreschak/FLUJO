/** A picture opens at a touch, has a visible way out, grows with two fingers and leads to the next one. */
import { ThemeProvider } from '@mui/material';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Picture } from '@/frontend/components/ui';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { createAppTheme } from '@/frontend/utils/muiTheme';

beforeAll(() => {
  window.PointerEvent ??= class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, options: PointerEventInit) {
      super(type, options);
      this.pointerId = options.pointerId ?? 0;
    }
  } as unknown as typeof PointerEvent;
});

const open = async (name: string) => {
  render(
    <I18nProvider><ThemeProvider theme={createAppTheme('light')}>
      <div data-pictures><Picture src="/cat.png" name="Cat" /><Picture src="/dog.png" name="Dog" /></div>
      <Picture src="/other.png" name="Elsewhere" />
    </ThemeProvider></I18nProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: `${name}: show in full size` }));
  return screen.findByRole('dialog', { name });
};
const large = () => screen.getByRole('dialog').querySelector('img')!;
const finger = (pointerId: number, what: 'Down' | 'Move' | 'Up', clientX: number, clientY = 100) =>
  fireEvent[`pointer${what}`](large(), { pointerId, clientX, clientY });

it('closes with its cross', async () => {
  await open('Cat');
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('grows with two fingers, and is no swipe then', async () => {
  await open('Cat');
  finger(1, 'Down', 100);
  finger(2, 'Down', 200);
  finger(2, 'Move', 300);
  expect(large().style.transform).toContain('scale(2)');
  finger(2, 'Up', 300);
  finger(1, 'Up', 0);
  expect(screen.getByRole('dialog', { name: 'Cat' })).toBeInTheDocument();
});

it('shows the next one after a swipe, and stops at the last', async () => {
  await open('Cat');
  finger(1, 'Down', 300);
  finger(1, 'Up', 100);
  expect(await screen.findByRole('dialog', { name: 'Dog' })).toBeInTheDocument();
  finger(1, 'Down', 300);
  finger(1, 'Up', 100);
  expect(screen.getByRole('dialog', { name: 'Dog' })).toBeInTheDocument();
  finger(1, 'Down', 100);
  finger(1, 'Up', 300);
  expect(await screen.findByRole('dialog', { name: 'Cat' })).toBeInTheDocument();
});

it('goes on with the arrow keys', async () => {
  fireEvent.keyDown(await open('Cat'), { key: 'ArrowRight' });
  expect(await screen.findByRole('dialog', { name: 'Dog' })).toBeInTheDocument();
});
