/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import { MenuItem } from '@mui/material';
import { Field, MenuHeading, SearchField } from '@/frontend/components/ui';
import Said from '@/frontend/components/ui/Said';
import { createAppTheme } from '@/frontend/utils/muiTheme';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const quiet = () => act(() => { jest.advanceTimersByTime(700); });

it('tells how much a search has found once the person stops typing', () => {
  const search = (words: string, found: number | undefined) => <SearchField search={words} found={found} onSearch={jest.fn()} />;
  const { rerender } = render(search('', 5));
  const said = () => screen.getByRole('status').textContent;
  rerender(search('m', 4));
  act(() => { jest.advanceTimersByTime(300); });
  rerender(search('ma', 1));
  act(() => { jest.advanceTimersByTime(600); });
  expect(said()).toBe('');
  quiet();
  expect(said()).toBe('1 found');
  rerender(search('max', 0));
  quiet();
  expect(said()).toBe('Nothing found.');
  rerender(search('maxi', undefined));
  quiet();
  expect(said()).toBe('');
});

it('says a sentence in a place that was there before', () => {
  const { rerender } = render(<Said>{undefined}</Said>);
  const place = screen.getByRole('status');
  rerender(<Said>Sam is connected</Said>);
  quiet();
  expect(place.textContent).toBe('Sam is connected');
});

describe('a list to choose from', () => {
  function openList() {
    const onChange = jest.fn();
    render(
      <ThemeProvider theme={createAppTheme('light')}>
        <Field select label="Service" value="a" onChange={onChange}>
          <MenuHeading key="heading">OpenAI</MenuHeading>
          <MenuItem value="a">OpenAI Responses</MenuItem>
          <MenuItem value="b">OpenAI Chat Completions</MenuItem>
        </Field>
      </ThemeProvider>,
    );
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Service' }));
    return onChange;
  }
  const type = (key: string) => {
    fireEvent.keyDown(document.activeElement!, { key });
    fireEvent.keyUp(document.activeElement!, { key });
  };

  it('has headings that are no entries', () => {
    openList();
    expect(screen.getAllByRole('option').map(entry => entry.textContent)).toEqual(['OpenAI Responses', 'OpenAI Chat Completions']);
  });

  it('takes a space as part of the name while one is typed, and chooses with it otherwise', () => {
    const onChange = openList();
    for (const key of ['o', 'p', 'e', 'n', 'a', 'i', ' ', 'c']) type(key);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe('OpenAI Chat Completions');
    act(() => { jest.advanceTimersByTime(1000); });
    type(' ');
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
