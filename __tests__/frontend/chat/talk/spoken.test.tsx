/** @jest-environment ./jest.environment.jsdom.cjs */
import { act } from '@testing-library/react';
import { messageWith, openTalk, wait } from './openTalk';
import { answers, asks } from './talkFixtures';

const state = () => document.querySelector('p[role="status"]')?.textContent;

it('says that the work was stopped, and not that the AI is finished', async () => {
  const { server, store } = await openTalk();
  server.startRun('chat');
  await wait();
  expect(state()).toBe('The AI is working');
  server.stopsSlowly = true;
  act(() => { void store.stopChat('chat'); });
  await wait();
  expect(state()).toBe('Stopping');
  server.finishRun('chat');
  await wait();
  expect(state()).toBe('Stopped');
  server.startRun('chat');
  await wait();
  server.finishRun('chat');
  await wait();
  expect(state()).toBe('The AI is finished');
});

it('names the writer of every answer, also where the name does not stand above it', async () => {
  const by = { answeredBy: { kind: 'ai' as const, id: 'claude', name: 'Claude', ais: [], apps: [], level: 'never' as const } };
  await openTalk([asks('1'), answers('2', 'One', by), asks('3'), answers('4', 'Two', by)]);
  expect(messageWith('2').querySelector('p[aria-hidden]')?.textContent).toBe('Claude');
  expect(messageWith('4').querySelector('p[aria-hidden]')).toBeNull();
  expect(messageWith('4').textContent).toMatch(/^Claude, /);
});
