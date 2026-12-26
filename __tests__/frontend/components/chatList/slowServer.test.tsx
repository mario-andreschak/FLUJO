/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, fireEvent, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import * as facts from '@/frontend/chat/list/rowFacts';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { aWhile } from '../../chat/chatWindow';
import {
  choose,
  closeBrowser,
  hoursAgo,
  linkOf,
  menuOf,
  openBrowser,
  openPage,
  pass,
  rowOf,
  serverWith,
  shownNames,
  threeChats,
  today,
} from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));
// These ship ESM, which Jest cannot load.
jest.mock('react-markdown', () => ({ __esModule: true, default: () => null }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/chat/list/rowFacts', () => {
  const real = jest.requireActual('@/frontend/chat/list/rowFacts');
  return { ...real, signOf: jest.fn(real.signOf) };
});

beforeEach(() => openBrowser());
afterEach(() => closeBrowser());

const opened = () => new URLSearchParams(window.location.search).get('conversation');
const undo = () => screen.queryByRole('button', { name: 'Undo' });

describe('when the server is slow', () => {
  it('the first visit says that the chats are loading', async () => {
    const { network } = await openPage(threeChats(), { prepare: page => { page.held = []; } });
    expect(screen.getByText('Loading chats')).toBeInTheDocument();
    expect(screen.queryByText('Your chats appear here.')).not.toBeInTheDocument();
    act(() => network.release());
    await pass();
    expect(screen.queryByText('Loading chats')).not.toBeInTheDocument();
    expect(shownNames()).toHaveLength(3);
  });

  it('a chat that is being duplicated says so, and its copy takes nobody away from another chat', async () => {
    const message = { id: 'm', role: 'user' as const, content: 'Hello', timestamp: 1 };
    const { network } = await openPage(serverWith({ id: 'Talk', messages: [message] }, { id: 'Other' }));
    network.held = [];
    await menuOf('Talk');
    await choose('Duplicate');
    expect(rowOf('Talk')).toHaveTextContent('Duplicating');
    expect(linkOf('Talk')).toHaveAccessibleName(expect.stringContaining('Duplicating'));
    fireEvent.click(linkOf('Other'));
    act(() => network.release());
    await pass();
    expect(shownNames()).toContain('Talk (copy)');
    expect(rowOf('Talk')).not.toHaveTextContent('Duplicating');
    expect(opened()).toBe('Other');
  });

  it('a chat that is being stopped says so until its work has ended', async () => {
    const server = serverWith({ id: 'Works' }, { id: 'Other' });
    server.startRun('Works');
    server.stopsSlowly = true;
    await openPage(server);
    await menuOf('Works');
    await choose('Stop');
    expect(rowOf('Works')).toHaveTextContent('Stopping');
    server.finishRun('Works');
    await pass();
    expect(rowOf('Works')).not.toHaveTextContent('Stopping');
  });

  it('a stop that did not arrive yet is said in the list, but not for the chat whose box says it', async () => {
    const server = serverWith({ id: 'Works' }, { id: 'Other' });
    server.startRun('Works');
    const { store, network } = await openPage(server);
    const said = () => screen.queryByText('FLUJO does not answer right now. It stops as soon as it does.');
    network.offline = true;
    await menuOf('Works');
    await choose('Stop');
    expect(said()).toBeInTheDocument();
    act(() => store.openChat('Works'));
    expect(said()).not.toBeInTheDocument();
    network.offline = false;
    await pass(60_000);
    expect(server.talk('Works').run).toBeUndefined();
  });

  it('a chat that was open before is stopped at what it does now', async () => {
    const server = serverWith({ id: 'Works' }, { id: 'Other' });
    server.startRun('Works');
    const { store } = await openPage(server);
    for (const chat of ['Works', 'Other']) {
      act(() => store.openChat(chat));
      await pass();
    }
    server.finishRun('Works');
    server.startRun('Works');
    await pass();
    await menuOf('Works');
    await choose('Stop');
    expect(server.talk('Works').run).toBeUndefined();
    expect(rowOf('Works')).not.toHaveTextContent(/Working|Stopping/);
  });
});

describe('when the server refuses', () => {
  it('a deleted chat is open again, without Undo, and the reason is seen wherever the list stands', async () => {
    const server = threeChats();
    server.undeletable.add('Second');
    await openPage(server);
    fireEvent.click(linkOf('Second'));
    await menuOf('Second');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(opened()).toBeNull();
    expect(undo()).toBeInTheDocument();
    await pass();
    expect(opened()).toBe('Second');
    expect(undo()).not.toBeInTheDocument();
    const reason = screen.getByRole('alert');
    expect(reason).toHaveTextContent('SecondThe chat was not deleted. It is back in the list.');
    expect(reason.closest('.scroller')).toBeNull();
  });

  it('a chat it did not delete is back at once, also under the pointer', async () => {
    const server = threeChats();
    server.undeletable.add('Second');
    const { network } = await openPage(server);
    network.held = [];
    await menuOf('Second');
    await choose('Delete');
    fireEvent.pointerMove(screen.getByRole('region', { name: 'Chats' }));
    expect(shownNames()).toEqual(['First', 'Third']);
    act(() => network.release());
    await pass();
    expect(screen.getByRole('alert')).toHaveTextContent('It is back in the list.');
    expect(shownNames()).toEqual(['First', 'Second', 'Third']);
  });

  it('Undo is for the chats that were really deleted', async () => {
    const server = threeChats();
    server.undeletable.add('Second');
    await openPage(server);
    for (const name of ['First', 'Second', 'Third']) fireEvent.click(linkOf(name), { ctrlKey: true });
    await menuOf('First');
    await choose('Delete');
    expect(screen.getByText('2 chats deleted')).toBeInTheDocument();
    fireEvent.click(undo()!);
    await pass();
    expect(shownNames()).toEqual(['First', 'Second', 'Third']);
  });

  it('archiving, there is nothing to undo', async () => {
    const { network } = await openPage(threeChats());
    network.refuseNext('markChats', 403);
    await menuOf('First');
    await choose('Archive');
    expect(shownNames()).toHaveLength(3);
    expect(undo()).not.toBeInTheDocument();
  });

  it('the mark that a chat was seen, nobody is told, and it is set again with the next news', async () => {
    const server = serverWith({ id: 'Talk', finishedAt: hoursAgo(1) });
    const { network } = await openPage(server, { page: <ChatPage /> });
    network.refuseNext('markChats', 403);
    fireEvent.click(linkOf('Talk'));
    await pass(aWhile);
    expect(network.count('markChats')).toBe(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    server.changeRow('Talk', { finishedAt: today });
    await pass();
    expect(network.count('markChats')).toBe(2);
    expect(rowOf('Talk')).not.toHaveTextContent('New answer');
  });
});

describe('Undo', () => {
  const deleteOpened = async () => {
    await openPage(threeChats());
    fireEvent.click(linkOf('Second'));
    await menuOf('Second');
    await choose('Delete');
    expect(opened()).toBeNull();
  };

  it('opens the chat again that was open', async () => {
    await deleteOpened();
    fireEvent.click(undo()!);
    expect(opened()).toBe('Second');
  });

  it('takes nobody away from another chat', async () => {
    await deleteOpened();
    fireEvent.click(linkOf('First'));
    fireEvent.click(undo()!);
    await pass();
    expect(shownNames()).toContain('Second');
    expect(opened()).toBe('First');
  });
});

describe('the page of a chat', () => {
  it('has no title until it is known', async () => {
    window.history.replaceState(null, '', '/chat?conversation=First');
    const { network } = await openPage(threeChats(), { page: <ChatPage />, prepare: page => { page.held = []; } });
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
    act(() => network.release());
    await pass();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('First');
  });
});

describe('a step of a chat', () => {
  it('paints only the row of this chat', async () => {
    const server = serverWith(...Array.from({ length: 12 }, (_, index) => ({ id: `Chat ${index}`, createdAt: hoursAgo(1) - index })));
    server.startRun('Chat 3');
    await openPage(server);
    const painted = jest.mocked(facts.signOf);
    painted.mockClear();
    server.changeRow('Chat 3', { updatedAt: today });
    await pass();
    expect(new Set(painted.mock.calls.map(([row]) => row.id))).toEqual(new Set(['Chat 3']));
    expect(within(rowOf('Chat 3')).getByText('Working')).toBeInTheDocument();
  });
});
