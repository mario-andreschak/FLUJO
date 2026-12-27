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
  expect(new Set(measured.mock.contexts)).toEqual(new Set([screen.getByText('Third', { selector: '[data-row] span' })]));
  expect(screen.getByRole('tooltip')).toHaveTextContent('Third');
});

describe('while a row has the focus', () => {
  const cutUnlessOpened = () => jest.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function measure(this: Element) {
    return this.closest('[aria-expanded="true"]') ? 0 : 100;
  });
  const Row = ({ says, isOpen }: { says: string; isOpen: boolean }) => (
    <div>
      <button aria-expanded={isOpen}><span>{says}</span></button>
      <CutTextHint row="button" text="span" placement="right" />
    </div>
  );
  const focusRow = () => {
    const matches = Element.prototype.matches;
    jest.spyOn(Element.prototype, 'matches').mockImplementation(function isIt(this: Element, selector: string) {
      return selector === ':focus-visible' ? this === document.activeElement : matches.call(this, selector);
    });
    act(() => screen.getByRole('button').focus());
  };
  const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(1_000); });

  it('goes away with Escape', async () => {
    cutUnlessOpened();
    render(<Row says="Reads the file" isOpen={false} />);
    focusRow();
    expect(screen.getByRole('tooltip')).toHaveTextContent('Reads the file');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('says what the row says now, and nothing over a row that was opened and says all itself', async () => {
    cutUnlessOpened();
    const { rerender } = render(<Row says="Reads the file" isOpen={false} />);
    focusRow();
    rerender(<Row says="Read the file" isOpen={false} />);
    await settle();
    expect(screen.getByRole('tooltip')).toHaveTextContent('Read the file');
    rerender(<Row says="Read the file" isOpen />);
    await settle();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});
