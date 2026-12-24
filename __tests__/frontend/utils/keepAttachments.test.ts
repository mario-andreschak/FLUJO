import { chatService } from '@/frontend/services/chat';
import type { Attachment, ChatMessage } from '@/frontend/components/Chat/chatApiContent';

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;
const file = (stored: Attachment['stored']): Attachment => ({ id: 'a', type: 'document', content: '', originalName: 'plan.blend', mimeType: 'application/x-blender', stored });

describe('keeping the files of a message with its chat', () => {
  const realFetch = global.fetch;
  let bodies: Array<Record<string, unknown>>;
  const server = (reply: (body: Record<string, unknown>) => Response | undefined) => {
    bodies = [];
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      const response = reply(body);
      if (!response) throw new TypeError('Failed to fetch');
      return response;
    }) as unknown as typeof fetch;
  };
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); global.fetch = realFetch; });

  it('asks again when the first try got lost', async () => {
    server(() => bodies.length === 1 ? undefined : bodies.length === 2 ? answer(503, {}) : answer(200, { uri: 'flujo://run/chat/u' }));
    const kept = chatService.keepAttachments('chat', [file([{ uploadId: 'u' }])]);
    await jest.advanceTimersByTimeAsync(60_000);
    await expect(kept).resolves.toMatchObject({ kept: true, attachments: [{ stored: [{ uploadId: 'u', uri: 'flujo://run/chat/u' }] }] });
  });

  it('says when a file is not there, and remembers those that are', async () => {
    server(body => body.uploadId === 'gone' ? answer(404, {}) : answer(200, { uri: 'flujo://run/chat/u' }));
    await expect(chatService.keepAttachments('chat', [file([{ uploadId: 'u', text: true }, { uploadId: 'gone' }])])).resolves.toMatchObject({
      kept: false, attachments: [{ stored: [{ uploadId: 'u', uri: 'flujo://run/chat/u' }, { uploadId: 'gone' }] }],
    });
  });

  it('copies a file that belongs to another chat, and leaves one of this chat as it is', async () => {
    server(() => answer(200, { uri: 'flujo://run/chat/copy' }));
    const { attachments } = await chatService.keepAttachments('chat', [
      file([{ uploadId: 'u', uri: 'flujo://run/other/u' }]), file([{ uploadId: 'v', uri: 'flujo://run/chat/v' }]),
    ]);
    expect(bodies).toEqual([{ copyOf: 'flujo://run/other/u' }]);
    expect(attachments.map(({ stored }) => stored?.[0].uri)).toEqual(['flujo://run/chat/copy', 'flujo://run/chat/v']);
  });

  it('gives a copied chat its own files and leaves other addresses alone', async () => {
    server(body => body.copyOf === 'flujo://run/old/file' ? answer(200, { uri: 'flujo://run/new/file' }) : answer(404, {}));
    const messages: ChatMessage[] = [
      { id: '1', role: 'user', timestamp: 1, content: 'kept as flujo://run/old/file: read it', attachments: [file([{ uploadId: 'u', uri: 'flujo://run/old/file' }])] },
      { id: '2', role: 'user', timestamp: 2, content: 'see flujo://run/old/unknown' },
      { id: '3', role: 'assistant', timestamp: 3, content: 'from flujo://run/old/result' },
    ];
    const moved = await chatService.takeFilesAlong('new', messages);
    expect(moved[0]).toMatchObject({ content: 'kept as flujo://run/new/file: read it', attachments: [{ stored: [{ uri: 'flujo://run/new/file' }] }] });
    expect(moved.slice(1)).toEqual(messages.slice(1));
    expect(bodies).toHaveLength(2);
  });
});
