import { act, fireEvent, render, screen } from '@testing-library/react';
import { CutTextHint } from '@/frontend/components/ui';

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('says the whole text where the pointer rests, and measures no row the pointer only passes', () => {
  const measured = jest.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(100);
  render(
    <div>
      {['First', 'Second', 'Third'].map(name => <p key={name} data-row><span>{name}</span></p>)}
      <CutTextHint row="[data-row]" text="span" placement="right" />
    </div>,
  );
  for (const name of ['First', 'Second', 'Third']) {
    fireEvent.pointerOver(screen.getByText(name));
    act(() => { jest.advanceTimersByTime(100); });
  }
  expect(measured).not.toHaveBeenCalled();
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  act(() => { jest.advanceTimersByTime(1_000); });
  expect(measured).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('tooltip')).toHaveTextContent('Third');
});
