/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, fireEvent, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { StandInServer } from '../../chat/standInServer';
import { choose, closeBrowser, hoursAgo, linkOf, menuOf, openBrowser, openPage, pass, shownNames } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

beforeEach(() => openBrowser());
afterEach(() => closeBrowser());

const press = (key: string, more: object = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });

async function openWithFive() {
  const server = new StandInServer();
  for (let index = 1; index <= 5; index += 1) {
    server.addChat({
      id: `Chat ${index}`, title: `Chat ${index}`, updatedAt: hoursAgo(index), source: 'chat',
      ...(index === 2 ? { helpers: { working: 0, total: 1, waiting: 0 } } : {}),
    });
  }
  server.addChat({ id: 'Helper', title: 'Helper', parentConversationId: 'Chat 2' });
  const page = await openPage(server);
  act(() => linkOf('Chat 1').focus());
  return page;
}

describe('the list with the keyboard', () => {
  it('has one stop for the Tab key, and the arrows go through the chats', async () => {
    await openWithFive();
    const stops = () => [...document.querySelectorAll('[data-chat] a[tabindex="0"]')].map(link => link.closest('li')!.dataset.chat);
    expect(stops()).toEqual(['Chat 1']);
    press('ArrowDown');
    expect(linkOf('Chat 2')).toHaveFocus();
    press('End');
    expect(linkOf('Chat 5')).toHaveFocus();
    press('ArrowDown');
    expect(linkOf('Chat 5')).toHaveFocus();
    expect(stops()).toEqual(['Chat 5']);
    press('Home');
    expect(linkOf('Chat 1')).toHaveFocus();
  });

  it('opens helpers to the right and closes them to the left', async () => {
    await openWithFive();
    press('ArrowDown');
    press('ArrowRight');
    await pass();
    expect(shownNames()).toContain('Helper');
    press('ArrowDown');
    expect(linkOf('Helper')).toHaveFocus();
    press('ArrowLeft');
    expect(linkOf('Chat 2')).toHaveFocus();
    press('ArrowLeft');
    expect(shownNames()).not.toContain('Helper');
    press('ArrowDown');
    press('ArrowRight');
    await pass();
    expect(shownNames()).toHaveLength(5);
  });

  it('chooses with Space, Shift and Ctrl+A, and Escape ends it', async () => {
    await openWithFive();
    const chosen = () => screen.queryAllByRole('checkbox').filter(box => (box as HTMLInputElement).checked).length;
    press(' ');
    expect(chosen()).toBe(1);
    press('ArrowDown', { shiftKey: true });
    press('ArrowDown', { shiftKey: true });
    expect(chosen()).toBe(3);
    press('ArrowUp', { shiftKey: true });
    expect(chosen()).toBe(2);
    press('a', { ctrlKey: true });
    await pass();
    expect(chosen()).toBe(5);
    press('Escape');
    expect(chosen()).toBe(0);
  });

  it('chooses with Shift from the chat that has the focus, not from the one that was opened before', async () => {
    await openWithFive();
    fireEvent.click(linkOf('Chat 1'));
    press('ArrowDown');
    press('ArrowDown');
    press('ArrowDown', { shiftKey: true });
    expect(screen.getAllByRole('checkbox').map(box => (box as HTMLInputElement).checked))
      .toEqual([false, false, true, true, false]);
  });

  it('F2 renames, Delete deletes, and the focus goes to the next chat', async () => {
    await openWithFive();
    press('F2');
    expect(screen.getByRole('textbox', { name: 'Name of the chat' })).toHaveFocus();
    press('Escape');
    expect(linkOf('Chat 1')).toHaveFocus();
    press('Delete');
    await pass();
    expect(shownNames()).toEqual(['Chat 2', 'Chat 3', 'Chat 4', 'Chat 5']);
    expect(linkOf('Chat 2')).toHaveFocus();
  });

  it('Delete held down deletes one chat, and Backspace with the Command key deletes too', async () => {
    await openWithFive();
    press('Delete');
    press('Delete', { repeat: true });
    await pass();
    press('Delete', { repeat: true });
    press('Backspace');
    await pass();
    expect(shownNames()).toEqual(['Chat 2', 'Chat 3', 'Chat 4', 'Chat 5']);
    press('Backspace', { metaKey: true });
    await pass();
    expect(shownNames()).toEqual(['Chat 3', 'Chat 4', 'Chat 5']);
  });

  it('a key at the end of the list does not take the focus back later', async () => {
    const { server } = await openWithFive();
    press('End');
    press('ArrowDown');
    const search = screen.getByRole('button', { name: 'Search chats' });
    act(() => search.focus());
    server.changeRow('Chat 5', { title: 'Another name' });
    await pass();
    expect(search).toHaveFocus();
  });

  it('the focus stays with a chat that goes to another group', async () => {
    const { server } = await openWithFive();
    press('End');
    server.changeRow('Chat 5', { waitingFor: 'question' });
    await pass();
    expect(shownNames()[0]).toBe('Chat 5');
    expect(linkOf('Chat 5')).toHaveFocus();
    act(() => linkOf('Chat 3').focus());
    await menuOf('Chat 3');
    await choose('Star');
    await pass(1_000);
    expect(linkOf('Chat 3')).toHaveFocus();
  });
});
