/** @jest-environment ./jest.environment.jsdom.cjs */
import { screen, within } from '@testing-library/react';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { showPart } from './setupPage';
import { StandInServer } from '../standInServer';
import { completeWindow } from '../../components/chatBox/boxWindow';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('next/navigation', () => jest.requireActual('../../components/chatList/navigation'));

beforeAll(completeWindow);
beforeAll(letTheBrowserMeasure);

/** Only the first test of a file can see it: after that the file of the cards is there. */
test('no name of a chat stands on Start without its card, also while the file of the cards is on its way', async () => {
  const server = new StandInServer();
  for (const title of ['Asks', 'Failed', 'Works']) {
    server.addChat({ id: title, title });
    server.startRun(title);
  }
  server.ask('Asks', 'asked', { title: 'Asks', text: 'Which one?' });
  server.failRun('Failed', { message: '402', httpStatus: 402, provider: 'openrouter' });

  const seen = new Set<string>();
  const watch = new MutationObserver(() => {
    for (const { textContent } of document.querySelectorAll('[data-cards] [role="group"][aria-label]')) seen.add(textContent ?? '');
  });
  watch.observe(document.body, { childList: true, subtree: true });
  await showPart(<ChatPage />, { server });
  const goesOn = await screen.findByRole('region', { name: 'Waiting or working' });
  await within(goesOn).findByRole('button', { name: 'Try again' });
  watch.disconnect();

  expect([...seen]).toEqual([expect.stringMatching(/^Asks.*Which one\?/), expect.stringMatching(/^Failed.*No credit left/)]);
  expect(goesOn.textContent).toContain('Works');
});
