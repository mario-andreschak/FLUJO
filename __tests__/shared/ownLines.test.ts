import { withLinesApart } from '@/backend/execution/flow/messageClock';
import { AFTER_CUT_OFF_LINE, clockLine, withFlujoLines, withoutOwnLines } from '@/utils/shared/ownLines';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { extractLatestDisplayableMessage, extractMessageText } from '@/utils/shared/conversationPreview';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';

const clock = clockLine(new Date('2026-12-25T18:55:00Z'));
const picture = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } } as const;

describe('the lines FLUJO writes behind a message for the AI', () => {
  it.each([
    ['the time, as FLUJO 3.51.4 sends it', { clock }],
    ['the time after a cut-off reply, as FLUJO 3.51.4 sends it', { clock, afterCutOff: true as const }],
    ['the time and the folder', { clock, workingFolder: 'C:\\Users\\me\\my project' }],
    ['no folder', { workingFolder: '' }],
    ['all of them', { clock, afterCutOff: true as const, workingFolder: '/home/me/project' }],
  ])('are no part of a name or a preview: %s', (_which, lines) => {
    const sent = withFlujoLines('hello #1', lines);
    expect(sent).toContain('[FLUJO] ');
    expect(buildConversationTitle(extractMessageText(sent))).toBe('hello #1');
    expect(extractLatestDisplayableMessage([{ role: 'user', content: sent }])?.text).toBe('hello #1');
    const parts = withFlujoLines([{ type: 'text', text: 'hello #1' }, picture], lines);
    expect(extractMessageText(parts)).toBe('hello #1');
    expect(extractMessageText(withFlujoLines('', lines))).toBe('');
  });

  it('are taken off alone: what a person wrote stays, also when it is about them', () => {
    for (const text of [
      `What does "${clock}" mean?`,
      `${clock}\nWhat does this line mean?`,
      `This stands at the end of a log:\n${clock}`,
      'Why does [FLUJO] Working folder: none stand there?',
      '[FLUJO] is a great name',
      'First\n\n[FLUJO] Sent by me',
    ]) {
      expect(withoutOwnLines(text)).toBe(text);
      expect(withoutOwnLines(`${text}\n\n${clock}`)).toBe(text);
    }
  });
});

describe('a message another FLUJO sent', () => {
  const message = (content: unknown, more: Partial<FlujoChatMessage> = {}) => ({ id: 'm', role: 'user', timestamp: 1, content, ...more }) as FlujoChatMessage;

  it('keeps only what the person wrote as its text, and the AI reads the same as before', () => {
    const lines = { clock, afterCutOff: true as const };
    for (const said of ['hello #1', [{ type: 'text' as const, text: 'hello #1' }, picture], '']) {
      const sent = withFlujoLines(said, lines);
      const kept = withLinesApart(message(sent));
      expect(kept).toMatchObject({ content: said, clock, afterCutOff: true });
      expect(withFlujoLines(kept.content as never, kept)).toEqual(sent);
    }
  });

  it('forgets the folder, which is on the other computer', () => {
    const kept = withLinesApart(message(withFlujoLines('hello', { clock, workingFolder: '/home/other' })));
    expect(kept).toEqual(message('hello', { clock }));
  });

  it('is left alone without such lines, and so is every answer', () => {
    const own = message('hello');
    expect(withLinesApart(own)).toBe(own);
    const answer = message(`As you see:\n\n${AFTER_CUT_OFF_LINE}`, { role: 'assistant' });
    expect(withLinesApart(answer)).toBe(answer);
  });
});
