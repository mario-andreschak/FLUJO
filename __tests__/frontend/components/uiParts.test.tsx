/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import React, { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Fold, ItemRow, LongList, MoreMenu, RowName, Section, TabbedContent } from '@/frontend/components/ui';
import UsedByList from '@/frontend/components/shared/UsedByList';

it('ItemRow gives a name two lines at most', () => {
  render(<><ItemRow primary="A long name" /><ItemRow primary={<RowName isStarred>Another one</RowName>} /></>);
  for (const name of ['A long name', 'Another one']) expect(screen.getByText(name)).toHaveStyle({ '-webkit-line-clamp': '2', overflow: 'hidden' });
  expect(screen.getByRole('img', { name: 'Starred' })).toBeInTheDocument();
});

it('ItemRow is one checkbox while several can be chosen, and draws its box in place of the picture', () => {
  const choose = jest.fn();
  const { rerender } = render(<ItemRow checked={false} onSelect={choose} leading={<span data-testid="picture" />} primary="Letters" />);
  const row = screen.getByRole('checkbox', { name: 'Letters', hidden: true });
  expect(row).not.toBeChecked();
  expect(screen.queryByTestId('picture')).toBeNull();
  const box = screen.getByTestId('CheckBoxOutlineBlankRoundedIcon');
  fireEvent.click(box);
  expect(choose).toHaveBeenCalledTimes(1);
  rerender(<ItemRow checked onSelect={choose} primary="Letters" />);
  expect(screen.getByRole('checkbox', { hidden: true })).toBeChecked();
  expect(screen.getByTestId('CheckBoxRoundedIcon')).toBeInTheDocument();
});

it('TabbedContent names its panel after the chosen tab and changes it with a click', () => {
  function Example() {
    const [tab, setTab] = useState<'one' | 'two'>('one');
    return (
      <TabbedContent label="Parts" tabs={[{ key: 'one', label: 'One' }, { key: 'two', label: 'Two' }]} selected={tab} onSelect={setTab}>
        Content of {tab}
      </TabbedContent>
    );
  }
  render(<Example />);
  fireEvent.click(within(screen.getByRole('tablist', { name: 'Parts' })).getByRole('tab', { name: 'Two' }));
  expect(screen.getByRole('tabpanel', { name: 'Two' })).toHaveTextContent('Content of two');
});

it('TabbedContent uses one choice field instead of wrapped rows on a phone', () => {
  const before = window.matchMedia;
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    onchange: null,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    addListener: jest.fn(),
    removeListener: jest.fn(),
    dispatchEvent: jest.fn(),
  }));
  try {
    render(
      <TabbedContent label="Parts" tabs={[{ key: 'one', label: 'One' }, { key: 'two', label: 'Two' }]} selected="one" onSelect={jest.fn()}>
        Content
      </TabbedContent>,
    );
    expect(screen.getByRole('combobox', { name: 'Parts' })).toHaveTextContent('One');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  } finally {
    window.matchMedia = before;
  }
});

describe('TabbedContent in a wide window', () => {
  const observer = global.ResizeObserver;
  const width = { ofPlace: 0, ofNames: 0 };
  const looks = new Set<() => void>();
  const placeIs = (ofPlace: number) => {
    width.ofPlace = ofPlace;
    act(() => looks.forEach(look => look()));
  };

  beforeAll(() => {
    global.ResizeObserver = class {
      constructor(private readonly look: () => void) {}
      observe() { looks.add(this.look); }
      unobserve() {}
      disconnect() { looks.delete(this.look); }
    } as unknown as typeof ResizeObserver;
    jest.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => width.ofPlace);
    jest.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(() => width.ofNames);
  });
  afterAll(() => {
    global.ResizeObserver = observer;
    jest.restoreAllMocks();
  });

  const parts = (...names: string[]) => (
    <TabbedContent label="Parts" tabs={names.map(name => ({ key: name, label: name }))} selected={names[0]} onSelect={jest.fn()}>Content</TabbedContent>
  );

  it('shows every name in one line, and a choice field as long as that line has no room', () => {
    Object.assign(width, { ofPlace: 300, ofNames: 301 });
    render(parts('One', 'Two'));
    expect(screen.getByRole('combobox', { name: 'Parts' })).toHaveTextContent('One');
    expect(screen.getByRole('tabpanel', { name: 'Parts' })).toHaveTextContent('Content');
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();

    placeIs(301);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['One', 'Two']);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();

    placeIs(300);
    expect(screen.getByRole('combobox', { name: 'Parts' })).toBeInTheDocument();
  });

  it('measures again when the names change', () => {
    Object.assign(width, { ofPlace: 300, ofNames: 400 });
    const { rerender } = render(parts('Übersicht', 'Versionen vergleichen'));
    expect(screen.getByRole('combobox', { name: 'Parts' })).toBeInTheDocument();

    width.ofNames = 200;
    rerender(parts('Overview', 'Compare versions'));
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Overview', 'Compare versions']);
  });

  it.each([
    ['tabs', 300],
    ['the field', 301],
  ])('shows %s after a phone was turned, as their names need %i of 300', (shown, ofNames) => {
    const before = window.matchMedia;
    const turns = new Set<() => void>();
    let isPhone = true;
    window.matchMedia = ((query: string) => ({
      get matches() { return isPhone && query.includes('max-width'); },
      media: query,
      addEventListener: (_event: string, turn: () => void) => { turns.add(turn); },
      removeEventListener: (_event: string, turn: () => void) => { turns.delete(turn); },
    })) as unknown as typeof window.matchMedia;
    try {
      Object.assign(width, { ofPlace: 300, ofNames });
      render(parts('One', 'Two'));
      expect(screen.getByRole('combobox', { name: 'Parts' })).toBeInTheDocument();
      isPhone = false;
      act(() => turns.forEach(turn => turn()));
      expect(screen.queryAllByRole('tab')).toHaveLength(shown === 'tabs' ? 2 : 0);
      expect(screen.queryAllByRole('combobox')).toHaveLength(shown === 'tabs' ? 0 : 1);
    } finally {
      window.matchMedia = before;
    }
  });
});

it('MoreMenu closes after a choice and is not there without one', async () => {
  const run = jest.fn();
  const { container, rerender } = render(<MoreMenu label="More for Ada" items={[{ key: 'a', label: 'Do it', onSelect: run }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'More for Ada' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Do it' }));
  expect(run).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { hidden: true, name: 'More for Ada' })).toHaveAttribute('aria-expanded', 'false');
  rerender(<MoreMenu label="More for Ada" items={[]} />);
  expect(container).toBeEmptyDOMElement();
});

it('MoreMenu keeps the entries it was opened with, and has new ones the next time', async () => {
  const [remove, later, rights] = [jest.fn(), jest.fn(), jest.fn()];
  const { rerender } = render(<MoreMenu label="More for Mail" items={[{ key: 'remove', label: 'Remove', onSelect: remove }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'More for Mail' }));
  await screen.findByRole('menuitem', { name: 'Remove' });
  rerender(<MoreMenu label="More for Mail" items={[{ key: 'rights', label: 'What it may do', onSelect: rights }, { key: 'remove', label: 'Remove', onSelect: later }]} />);
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Remove']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));
  expect([remove, later, rights].map((run) => run.mock.calls.length)).toEqual([0, 1, 0]);
  fireEvent.click(screen.getByRole('button', { hidden: true, name: 'More for Mail' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['What it may do', 'Remove']);
});

it('Fold shows its content only when opened', () => {
  render(<Fold title="More options">Hidden words</Fold>);
  expect(screen.queryByText('Hidden words')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'More options' }));
  expect(screen.getByText('Hidden words')).toBeVisible();
  expect(screen.getByRole('button', { name: 'More options' })).toHaveAttribute('aria-expanded', 'true');
});

it('Used by is the same section of rows everywhere and says nothing when there are no rows', () => {
  const { rerender } = render(<UsedByList title="Used by" refs={[{ kind: 'flow', id: 'one', name: 'Mail agent' }]} />);
  expect(screen.getByRole('heading', { level: 2, name: 'Used by' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Mail agent' })).toHaveAttribute('href');
  rerender(<UsedByList title="Used by" refs={[]} />);
  expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  rerender(<UsedByList title="Used by 2 agents" refs={[{ kind: 'flow', id: '', name: 'Mail agent' }]} />);
  expect(screen.getByRole('heading', { level: 2, name: 'Used by 2 agents' })).toBeInTheDocument();
});

it('Section is a named part an address can lead to', () => {
  render(<Section title="Apps" anchor="apps">Mail</Section>);
  expect(screen.getByRole('region', { name: 'Apps' })).toHaveAttribute('id', 'apps');
});

it('LongList shows a part of many rows, and moves the focus to the next row when the one in use goes away', () => {
  const list = (items: string[]) => (
    <LongList items={items} itemKey={(item) => item} first={2} label="Notes">{(item) => <button type="button">{item}</button>}</LongList>
  );
  const { rerender } = render(list(['a', 'b', 'c']));
  expect(screen.queryByRole('button', { name: 'c' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show more (1)' }));
  screen.getByRole('button', { name: 'b' }).focus();
  rerender(list(['a', 'c']));
  expect(screen.getByRole('button', { name: 'c' }).closest('li')).toHaveFocus();
});

it('LongList needs one click to go on, however few rows stand there at first', () => {
  const events = Array.from({ length: 200 }, (_, index) => `Event ${index}`);
  render(<LongList items={events} itemKey={(item) => item} first={5} label="What happened">{(item) => item}</LongList>);
  expect(within(screen.getByRole('list', { name: 'What happened' })).getAllByRole('listitem')).toHaveLength(5);
  fireEvent.click(screen.getByRole('button', { name: 'Show more (195)' }));
  expect(within(screen.getByRole('list', { name: 'What happened' })).getAllByRole('listitem')).toHaveLength(55);
});

it('LongList goes on by itself after the first click, and waits for rows that are still on their way', () => {
  const observed: (() => void)[] = [];
  const original = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(seen: IntersectionObserverCallback) { observed.push(() => seen([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)); }
    observe() {}
    disconnect() { observed.pop(); }
  } as unknown as typeof IntersectionObserver;
  try {
    const onMore = jest.fn();
    const list = (count: number) => (
      <LongList items={Array.from({ length: count }, (_, index) => `Note ${index}`)} total={400} onMore={onMore} itemKey={(item) => item}>{(item) => item}</LongList>
    );
    const { rerender } = render(list(50));
    expect(observed).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show more (350)' }));
    expect(onMore).toHaveBeenLastCalledWith(100);
    expect(observed).toHaveLength(0);
    rerender(list(100));
    act(() => observed[0]());
    expect(onMore).toHaveBeenLastCalledWith(150);
    expect(observed).toHaveLength(0);
  } finally {
    globalThis.IntersectionObserver = original;
  }
});
