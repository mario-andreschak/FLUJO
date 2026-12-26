import { automationMessageOf, composeTriggerPrompt } from '@/shared/utils/automationMessage';

const TOLD = 'Say one word.\n\n```json\n{"a": 1}\n```';

describe('the message an automation writes', () => {
  it('comes apart into what was told, why it ran and when it runs again', () => {
    const info = { executionName: 'Word of the day', trigger: 'manual', lastRun: null, nextPlannedRun: '2026-12-28T08:00:00.000Z' };
    const message = automationMessageOf(composeTriggerPrompt(TOLD, {}, info));
    expect(message).toEqual({ told: TOLD, cause: { kind: 'manual' }, nextRun: '2026-12-28T08:00:00.000Z', info: JSON.stringify(info, null, 2) });
  });

  it('keeps data that looks like the block itself where it is', () => {
    const inside = composeTriggerPrompt('other', {}, { trigger: 'schedule' });
    expect(automationMessageOf(composeTriggerPrompt(TOLD, { context: { body: inside } }, { trigger: 'webhook' })))
      .toMatchObject({ told: TOLD, cause: { kind: 'webhook' } });
  });

  it('says what happened to files', () => {
    const files = (...events: string[]) => automationMessageOf(composeTriggerPrompt('', {
      context: { watchedPath: '/in', events: events.map(event => ({ event, path: '/in/a' })) },
    }, { trigger: 'file' }))?.cause;
    expect(files('add')).toEqual({ kind: 'file', count: 1, change: 'add' });
    expect(files('add', 'change')).toEqual({ kind: 'file', count: 2 });
  });

  it('says what an app reported', () => {
    const reported = (context: Record<string, unknown>) => automationMessageOf(composeTriggerPrompt('', { context }, { trigger: 'mcp-event' }))?.cause;
    expect(reported({ messages: [{ content: 'a' }, { content: 'b' }, { content: 'c' }] })).toEqual({ kind: 'mcp-event', count: 3 });
    expect(reported({ event: { name: 'order.paid' } })).toEqual({ kind: 'mcp-event', event: 'order.paid' });
    expect(reported({ events: [{ name: 'order.paid' }, { name: 'order.paid' }] })).toEqual({ kind: 'mcp-event', count: 2, event: 'order.paid' });
  });

  it.each(['Say one word.', TOLD, `${TOLD}\n\n[Run info — mine]\n\`\`\`json\nnothing\n\`\`\``])('is not a message a person wrote', text => {
    expect(automationMessageOf(text)).toBeUndefined();
  });
});
