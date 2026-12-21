import type { ChatMessage } from '@/frontend/components/Chat/chatApiContent';
import {
  DEFAULT_BUBBLE_HEIGHT_PX,
  MAX_WINDOW_BUBBLES,
  MIN_WINDOW_BUBBLES,
  computeWindowSize,
  computeWindowSpacerHeights,
  findBubbleIndexAtOffset,
  resolveRenderableMessages,
  resolveWindowRange,
} from '@/frontend/components/Chat/messageWindowModel';
import {
  buildSearchableBubbles,
  findConversationSearchMatches,
} from '@/frontend/components/Chat/conversationSearch';

function makeMessages(count: number, startOffset = 0): ChatMessage[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = startOffset + idx;
    return {
      id: `msg-${num}`,
      timestamp: 1000 + num,
      role: num % 2 === 0 ? 'user' : 'assistant',
      content: `Message number ${num} body text`,
    } as ChatMessage;
  });
}

describe('messageWindowModel (#1861)', () => {
  it('projects renderable bubbles and maps hoisted tool calls and tool results to their anchor bubble', () => {
    const messages: ChatMessage[] = [
      { id: 'u-1', timestamp: 1, role: 'user', content: 'Run checks' } as ChatMessage,
      { id: 'a-anchor', timestamp: 2, role: 'assistant', content: 'Running tools now' } as ChatMessage,
      {
        id: 'a-hoisted',
        timestamp: 3,
        role: 'assistant',
        content: '',
        tool_calls: [{
          id: 'tc-1',
          type: 'function',
          function: { name: 'read_file', arguments: '{"path":"README.md"}' },
        }],
      } as ChatMessage,
      {
        id: 'tool-res-1',
        timestamp: 4,
        role: 'tool',
        tool_call_id: 'tc-1',
        content: 'File contents: secret-giraffe-token',
      } as ChatMessage,
      {
        id: 'a-handoff',
        timestamp: 5,
        role: 'assistant',
        content: '',
        tool_calls: [{
          id: 'tc-handoff',
          type: 'function',
          function: { name: 'handoff_to_reviewer', arguments: '{}' },
        }],
      } as ChatMessage,
      {
        id: 'tool-handoff-res',
        timestamp: 6,
        role: 'tool',
        tool_call_id: 'tc-handoff',
        content: '{"handoff":true}',
      } as ChatMessage,
    ];

    const projection = resolveRenderableMessages(messages);

    expect(projection.renderableMessages.map((m) => m.id)).toEqual(['u-1', 'a-anchor']);
    expect(projection.bubbleIdByMessageId.get('a-hoisted')).toBe('a-anchor');
    expect(projection.bubbleIdByMessageId.get('tool-res-1')).toBe('a-anchor');
    expect(projection.bubbleIdByMessageId.get('a-handoff')).toBe('a-anchor');
    expect(projection.bubbleIdByMessageId.get('tool-handoff-res')).toBe('a-anchor');
  });

  it('scales window bounds with viewport height within safe limits', () => {
    expect(computeWindowSize(0)).toBe(80);
    expect(computeWindowSize(Number.NaN)).toBe(80);
    expect(computeWindowSize(300)).toBe(MIN_WINDOW_BUBBLES);
    expect(computeWindowSize(900)).toBeGreaterThanOrEqual(MIN_WINDOW_BUBBLES);
    expect(computeWindowSize(900)).toBeLessThanOrEqual(MAX_WINDOW_BUBBLES);
    expect(computeWindowSize(4000)).toBe(MAX_WINDOW_BUBBLES);
  });

  it('keeps an anchored window pointing at the exact same messages across head prepends and tail appends', () => {
    const initial = makeMessages(200, 300); // msg-300 .. msg-499
    const initialProj = resolveRenderableMessages(initial);

    const mode = {
      kind: 'anchored' as const,
      anchorBubbleId: 'msg-350',
      offsetBeforeAnchor: 30,
    };
    const range1 = resolveWindowRange(
      initialProj.renderableMessages.length,
      80,
      mode,
      initialProj.indexByBubbleId,
    );
    expect(initialProj.renderableMessages[range1.startIndex].id).toBe('msg-320');
    expect(range1.endIndex - range1.startIndex).toBe(80);

    // Prepend 300 older messages at index 0 (msg-0 .. msg-299) AND append 20 streamed messages at the tail.
    const expanded = [
      ...makeMessages(300, 0),
      ...initial,
      ...makeMessages(20, 500),
    ];
    const expandedProj = resolveRenderableMessages(expanded);
    const range2 = resolveWindowRange(
      expandedProj.renderableMessages.length,
      80,
      mode,
      expandedProj.indexByBubbleId,
    );

    expect(expandedProj.renderableMessages[range2.startIndex].id).toBe('msg-320');
    expect(expandedProj.renderableMessages[range2.endIndex - 1].id).toBe('msg-399');
  });

  it('heals automatically to the tail slice if a revert removes the anchor bubble', () => {
    const messages = makeMessages(150, 0);
    const proj = resolveRenderableMessages(messages);
    const healed = resolveWindowRange(
      proj.renderableMessages.length,
      80,
      { kind: 'anchored', anchorBubbleId: 'deleted-msg', offsetBeforeAnchor: 40 },
      proj.indexByBubbleId,
    );
    expect(healed).toEqual({ startIndex: 70, endIndex: 150 });
  });

  it('computes exact spacer heights and resolves scroll offsets across 600 messages', () => {
    const messages = makeMessages(600, 0);
    const measured = new Map<string, number>([
      ['msg-0', 200],
      ['msg-1', 100],
      ['msg-2', 150],
    ]);
    // Average of [200, 100, 150] = 150px.
    const layout = computeWindowSpacerHeights(messages, 100, 180, measured);
    expect(layout.averageHeight).toBe(150);
    expect(layout.topSpacerHeight).toBe(200 + 100 + 150 + 97 * 150);
    expect(layout.bottomSpacerHeight).toBe((600 - 180) * 150);

    expect(findBubbleIndexAtOffset(messages, measured, layout.averageHeight, 0)).toBe(0);
    expect(findBubbleIndexAtOffset(messages, measured, layout.averageHeight, 199)).toBe(0);
    expect(findBubbleIndexAtOffset(messages, measured, layout.averageHeight, 210)).toBe(1);
    expect(findBubbleIndexAtOffset(messages, measured, layout.averageHeight, 310)).toBe(2);
    expect(findBubbleIndexAtOffset(messages, measured, layout.averageHeight, 999999)).toBe(599);

    const emptyMeasured = computeWindowSpacerHeights(messages, 10, 90, new Map());
    expect(emptyMeasured.averageHeight).toBe(DEFAULT_BUBBLE_HEIGHT_PX);
  });
});

describe('conversationSearch (#1861)', () => {
  it('indexes and searches across 500+ messages including multipart parts, attachments, and paired tool payloads', () => {
    const messages: ChatMessage[] = [
      ...makeMessages(250, 0),
      {
        id: 'early-multipart',
        timestamp: 2000,
        role: 'user',
        content: [
          { type: 'text', text: 'Inspect QuantumBeacon architecture' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
        ],
        attachments: [{ id: 'att-1', type: 'document', content: '', originalName: 'roadmap-2027.pdf' }],
      } as unknown as ChatMessage,
      {
        id: 'assistant-with-tool',
        timestamp: 2001,
        role: 'assistant',
        content: 'Checked configuration.',
        tool_calls: [{
          id: 'tc-cfg',
          type: 'function',
          function: { name: 'read_config', arguments: '{"env":"staging-nebula"}' },
        }],
      } as ChatMessage,
      {
        id: 'tool-cfg-result',
        timestamp: 2002,
        role: 'tool',
        tool_call_id: 'tc-cfg',
        content: 'port=9091, cluster=hyperion-prime',
      } as ChatMessage,
      ...makeMessages(250, 260),
    ];

    const index = buildSearchableBubbles(messages);

    expect(findConversationSearchMatches(index, '   ')).toEqual([]);
    expect(findConversationSearchMatches(index, 'quantumbeacon').map((m) => m.bubbleId)).toEqual([
      'early-multipart',
    ]);
    expect(findConversationSearchMatches(index, 'roadmap-2027.pdf').map((m) => m.bubbleId)).toEqual([
      'early-multipart',
    ]);
    expect(findConversationSearchMatches(index, 'staging-nebula').map((m) => m.bubbleId)).toEqual([
      'assistant-with-tool',
    ]);
    expect(findConversationSearchMatches(index, 'HYPERION-PRIME').map((m) => m.bubbleId)).toEqual([
      'assistant-with-tool',
    ]);
    expect(findConversationSearchMatches(index, 'Message number 5 body').map((m) => m.bubbleId)).toEqual([
      'msg-5',
    ]);
  });
});
