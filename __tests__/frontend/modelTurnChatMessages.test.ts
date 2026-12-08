import { readModelTurnInspection } from '@/frontend/services/chat/modelTurnInspection';
import { modelTurnChatMessages } from '@/frontend/components/Chat/modelTurnChatMessages';
import {
  claudeModelTurn,
  claudeReplyText,
  claudeSystemText,
  claudeToolArguments,
  claudeToolContent,
  claudeUserText,
  modelTurnArchiveResponse,
} from '../fixtures/claudeModelTurn';

const mediaUrl = (id: string) => `/media/${id}`;

describe('model turn chat messages', () => {
  it('decodes each archived Claude message exactly once, with quotes, newlines and backslashes as written', async () => {
    const inspection = await readModelTurnInspection(modelTurnArchiveResponse(claudeModelTurn));
    const chat = modelTurnChatMessages(inspection.wire, inspection.entry, mediaUrl);

    expect(chat.system).toEqual([claudeSystemText]);
    expect(chat.messages.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(chat.messages[0].content).toBe(claudeUserText);
    expect(chat.messages[1].tool_calls?.[0]).toMatchObject({ function: { arguments: claudeToolArguments } });
    expect(chat.messages[2].content).toBe(claudeToolContent);
    expect(JSON.parse(JSON.parse(chat.messages[2].content as string).content[0].text)).toEqual({
      path: 'C:\\Users\\me\\notes.txt',
      text: 'line "one"\nline two',
    });
    expect(chat.messages[3].content).toEqual([
      { type: 'text', text: claudeReplyText },
      { type: 'image_url', image_url: { url: '/media/media-1' } },
    ]);
    expect(new Set(chat.messages.map(message => message.id)).size).toBe(4);
  });

  it('gives the same messages for a plain snapshot as for the archived bytes', async () => {
    const inspection = await readModelTurnInspection(modelTurnArchiveResponse(claudeModelTurn));
    expect(modelTurnChatMessages(claudeModelTurn.genericWire, claudeModelTurn.entry, mediaUrl))
      .toEqual(modelTurnChatMessages(inspection.wire, claudeModelTurn.entry, mediaUrl));
  });

  it('shows nothing rather than guessing when the stored value is not a list', async () => {
    const inspection = await readModelTurnInspection(modelTurnArchiveResponse({ ...claudeModelTurn, genericWire: { role: 'user' } }));
    expect(modelTurnChatMessages(inspection.wire, claudeModelTurn.entry, mediaUrl)).toEqual({ system: [], messages: [] });
  });
});
