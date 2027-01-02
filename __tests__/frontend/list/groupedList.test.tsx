/** @jest-environment ./jest.environment.jsdom.cjs */
import { createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { ItemRow } from '@/frontend/components/ui';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import GroupedList from '@/frontend/components/shared/list/GroupedList';
import type { Lens } from '@/frontend/components/shared/list/lens';
import type { Move } from '@/frontend/components/shared/list/moves';
import { useChoosing } from '@/frontend/components/shared/list/useChoosing';
import { useListLook, useListView } from '@/frontend/components/shared/list/useListView';

interface Thing { id: string; folder: string; isOn: boolean }
const things: Thing[] = [
  { id: 'Ant', folder: '', isOn: true }, { id: 'Bee', folder: '', isOn: false }, { id: 'Cat', folder: '', isOn: true },
  { id: 'Dog', folder: 'Pets', isOn: true }, { id: 'Emu', folder: 'Pets', isOn: true },
];
const lens: Lens<Thing> = {
  idOf: ({ id }) => id, nameOf: ({ id }) => id, textsOf: () => [], folderOf: ({ folder }) => folder, sorts: [], groups: [],
  facets: [{ key: 'state', label: 'State', valuesOf: ({ isOn }) => [isOn ? { key: 'on', label: 'On' } : { key: 'off', label: 'Off' }], quick: ['off'] }],
};
const onMove = jest.fn<void, [Move]>();
const onOpen = jest.fn<void, [string]>();
const onDelete = jest.fn<void, [string[]]>();

function Page() {
  const view = useListView({ look: useListLook('things'), items: things, lens });
  const choosing = useChoosing({ shown: view.shown.map(({ id }) => id), openId: 'Ant', onOpen });
  return (
    <GroupedList
      view={view} choosing={choosing} openId="Ant" folders={['Pets']} onMove={onMove} more={[]}
      menuOf={chosen => [{ key: 'delete', label: 'Delete', onSelect: () => onDelete(chosen.map(({ id }) => id)) }]}
    >
      {({ id }, { isOpen, isChosen, onSelect }) => <ItemRow href={isChosen === undefined ? `/?thing=${id}` : undefined} checked={isChosen} selected={isChosen ?? isOpen} onSelect={onSelect} primary={id} />}
    </GroupedList>
  );
}

const row = (name: string) => document.querySelector(`[data-row-id="${name}"]`)!;
const press = (name: string, how: object = {}) => fireEvent.click(row(name).querySelector('a, button')!, how);
const chosen = () => things.map(({ id }) => id).filter(id => row(id)?.querySelector('[aria-checked="true"]'));
const shown = () => [...document.querySelectorAll('[data-row-id]')].map(one => one.getAttribute('data-row-id'));
const head = () => screen.getByRole('button', { name: 'Pets 2' });

/** jsdom lays nothing out, so each row is ten high and a drop at 9 is in its lower half. */
const drag = (from: string, to: Element, at: 'upper' | 'lower' = 'upper') => {
  const dataTransfer = { setData: jest.fn(), setDragImage: jest.fn() };
  to.getBoundingClientRect = () => ({ top: 0, height: 10 } as DOMRect);
  fireEvent.dragStart(row(from), { dataTransfer });
  fireEvent.drag(row(from), { dataTransfer });
  for (const name of ['dragOver', 'drop'] as const) {
    const event = createEvent[name](to, { dataTransfer });
    Object.defineProperty(event, 'clientY', { value: at === 'upper' ? 1 : 9 });
    fireEvent(to, event);
  }
};

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  render(<I18nProvider><Page /></I18nProvider>);
});

it('closes and opens a folder, and finds what is in a closed one', () => {
  fireEvent.click(head());
  expect(shown()).toEqual(['Ant', 'Bee', 'Cat']);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'dog' } });
  expect(shown()).toEqual(['Dog']);
});

it('chooses with Ctrl and Shift as in a folder of the computer, and opens with a plain click', () => {
  press('Ant');
  expect(onOpen).toHaveBeenCalledWith('Ant');
  press('Cat', { ctrlKey: true });
  expect(chosen()).toEqual(['Ant', 'Cat']);
  press('Emu', { shiftKey: true });
  expect(chosen()).toEqual(['Ant', 'Cat', 'Dog', 'Emu']);
  press('Dog', { metaKey: true });
  expect(chosen()).toEqual(['Ant', 'Cat', 'Emu']);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(chosen()).toEqual([]);
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it('leaves the first one out when nobody opened it', () => {
  press('Cat', { ctrlKey: true });
  expect(chosen()).toEqual(['Cat']);
});

it('chooses all with Ctrl+A and does one thing with all of them', () => {
  fireEvent.keyDown(row('Bee').querySelector('a')!, { key: 'a', ctrlKey: true });
  fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Delete' }));
  expect(onDelete).toHaveBeenCalledWith(['Ant', 'Bee', 'Cat', 'Dog', 'Emu']);
  expect(screen.queryByRole('toolbar')).toBeNull();
});

it('drags one to another place, into a folder, and several together', () => {
  drag('Cat', row('Ant'));
  expect(onMove).toHaveBeenLastCalledWith({ ids: ['Cat'], folder: '', near: { id: 'Ant', side: 'above' } });
  drag('Ant', row('Dog'), 'lower');
  expect(onMove).toHaveBeenLastCalledWith({ ids: ['Ant'], folder: 'Pets', near: { id: 'Emu', side: 'above' } });
  drag('Ant', head().closest('[data-section]')!);
  expect(onMove).toHaveBeenLastCalledWith({ ids: ['Ant'], folder: 'Pets' });
  press('Cat', { ctrlKey: true });
  press('Ant', { ctrlKey: true });
  drag('Cat', head().closest('[data-section]')!);
  expect(onMove).toHaveBeenLastCalledWith({ ids: ['Ant', 'Cat'], folder: 'Pets' });
});

it('moves with Alt and an arrow key', () => {
  fireEvent.keyDown(row('Bee').querySelector('a')!, { key: 'ArrowDown', altKey: true });
  expect(onMove).toHaveBeenCalledWith({ ids: ['Bee'], folder: '', near: { id: 'Cat', side: 'below' } });
});

it('offers the same with the right button, for the chosen ones together', async () => {
  fireEvent.contextMenu(row('Bee'));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move up' }));
  expect(onMove).toHaveBeenCalledWith({ ids: ['Bee'], folder: '', near: { id: 'Ant', side: 'above' } });
  press('Cat', { ctrlKey: true });
  press('Ant', { ctrlKey: true });
  fireEvent.contextMenu(row('Cat'));
  fireEvent.click(within(await screen.findByRole('menu', { name: 'For the chosen ones' })).getByRole('menuitem', { name: 'Delete' }));
  expect(onDelete).toHaveBeenCalledWith(['Ant', 'Cat']);
});

it('filters with one press and shows all again', () => {
  fireEvent.click(screen.getByRole('button', { name: 'Off 1' }));
  expect(shown()).toEqual(['Bee']);
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  expect(shown()).toHaveLength(5);
});

it('sorts by name and the other way round, and leaves the order the person made alone', () => {
  fireEvent.click(screen.getByRole('button', { name: 'Sort and group' }));
  expect(screen.queryByRole('checkbox', { name: 'The other way round' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Name' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'The other way round' }));
  expect(shown()).toEqual(['Cat', 'Bee', 'Ant', 'Emu', 'Dog']);
  fireEvent.click(screen.getByRole('radio', { name: 'My order' }));
  expect(shown()).toEqual(['Ant', 'Bee', 'Cat', 'Dog', 'Emu']);
});

it('dissolves a folder and keeps what is in it', async () => {
  fireEvent.click(screen.getByRole('button', { name: 'More for the folder Pets' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove folder, keep everything in it' }));
  expect(onMove).toHaveBeenCalledWith({ ids: ['Dog', 'Emu'], folder: '' });
});
