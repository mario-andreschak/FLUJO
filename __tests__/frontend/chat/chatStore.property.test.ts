import * as fc from 'fast-check';
import { createChatStore, selectChatPicture, type ChatStore } from '@/frontend/chat/store';
import { StandInChatServer, StandInDraftDatabase } from './standInServer';

type Operation =
  | 'word'
  | 'repeat'
  | 'reverse'
  | 'lose'
  | 'break'
  | 'restart'
  | 'reload';

describe('chat store convergence', () => {
  it('ends at the server picture after random event orders, reloads, and broken connections', async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.constantFrom<Operation>(
        'word',
        'repeat',
        'reverse',
        'lose',
        'break',
        'restart',
        'reload',
      ), { minLength: 1, maxLength: 35 }),
      async operations => {
        const server = new StandInChatServer();
        server.seedChat({ id: 'chat-1' });
        const drafts = new StandInDraftDatabase();
        let store: ChatStore;

        const load = async () => {
          store = createChatStore({ api: server.api(), drafts });
          await store.start();
          await store.openChat('chat-1');
        };

        await load();
        server.holdStream();
        let word = 0;
        for (const operation of operations) {
          switch (operation) {
            case 'word':
              server.appendAssistantWord('chat-1', 'answer', String(word++ % 10));
              break;
            case 'repeat':
              server.flushStream({ repeat: 3 });
              server.holdStream();
              break;
            case 'reverse':
              server.flushStream({ order: 'reverse' });
              server.holdStream();
              break;
            case 'lose':
              server.flushStream({ drop: new Set([0]) });
              server.holdStream();
              break;
            case 'break':
              server.breakAfter(1);
              server.flushStream();
              server.holdStream();
              break;
            case 'restart':
              server.restart();
              break;
            case 'reload':
              store!.destroy();
              await load();
              server.holdStream();
              break;
          }
          await Promise.resolve();
        }

        server.flushStream({ order: 'reverse', repeat: 2 });
        await store!.resume();
        await store!.waitForIdle();

        expect(selectChatPicture(store!.get(), 'chat-1')).toEqual(server.picture('chat-1'));
        store!.destroy();
      },
    ), { numRuns: 60 });
  });
});
