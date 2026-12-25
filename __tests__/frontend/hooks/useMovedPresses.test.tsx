import { fireEvent, render, screen } from '@testing-library/react';
import { useMovedPresses } from '@/frontend/hooks/useMovedPresses';

const onPress = jest.fn();
const onPage = jest.fn();

function Page() {
  useMovedPresses();
  return <main onClick={onPage}><p>Text</p><button onClick={onPress}><span>Save</span></button><button disabled>Off</button></main>;
}

beforeEach(() => {
  jest.clearAllMocks();
  render(<Page />);
});

const down = (on: Element, more: object = {}) => fireEvent(on, new MouseEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 100, ...more }));
/** Where the browser sends the click when press and release are over different things. */
const clickOnBoth = (more: object = {}) => fireEvent.click(screen.getByRole('main'), { detail: 1, clientX: 50, clientY: 100, ...more });

it('counts a press for the button that slid away under a still pointer, once', () => {
  down(screen.getByText('Save'));
  clickOnBoth({ clientY: 102 });
  expect(onPress).toHaveBeenCalledTimes(1);
  clickOnBoth();
  expect(onPress).toHaveBeenCalledTimes(1);
});

it('leaves an ordinary click alone', () => {
  const button = screen.getByRole('button', { name: 'Save' });
  down(button);
  fireEvent.click(button, { detail: 1, clientX: 50, clientY: 100 });
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(onPage).toHaveBeenCalledTimes(1);
});

it('presses nothing when the person moved away, used another button of the mouse, or began elsewhere', () => {
  const button = screen.getByRole('button', { name: 'Save' });
  down(button);
  clickOnBoth({ clientY: 140 });
  down(button, { button: 2 });
  clickOnBoth();
  down(button);
  down(screen.getByText('Text'));
  clickOnBoth();
  expect(onPress).not.toHaveBeenCalled();
  expect(onPage).toHaveBeenCalledTimes(3);
});
