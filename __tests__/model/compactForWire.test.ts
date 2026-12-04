import type OpenAI from 'openai';
import { compactForWire, compactionBoundary, couldCompact, wireHasRunResourceUri } from '@/backend/execution/flow/handlers/compactForWire';
import type { ToolResourceMarker } from '@/backend/services/model/adapters/types';
import type { RunResourceEntry } from '@/shared/types/runResources';

jest.mock('@/utils/logger', () => {
  const log = { verbose: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { createLogger: () => log };
});

type Msg = OpenAI.ChatCompletionMessageParam;

/** A markers map whose tool_call_id -> captured result URI, matching #168 shape. */
function markersFor(callId: string, uri: string): Map<string, ToolResourceMarker> {
  const entry = { uri } as RunResourceEntry;
  return new Map([[callId, { result: entry }]]);
}

const big = (n: number) => 'x'.repeat(n);

/** An assistant turn that calls one tool, followed by its tool result. */
function toolTurn(callId: string, resultLen: number, prose = ''): Msg[] {
  return [
    {
      role: 'assistant',
      content: prose,
      tool_calls: [
        { id: callId, type: 'function', function: { name: 'download', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: callId, content: big(resultLen) },
  ];
}

describe('compactForWire', () => {
  it('does not arm read_resource for media URIs that are auto-hydrated before dispatch', () => {
    const mediaOnly = [{
      role: 'user',
      content: [{
        type: 'video_url',
        video_url: { url: 'flujo://run/conv-1/video-1' },
      }],
    }] as unknown as Msg[];
    expect(wireHasRunResourceUri(mediaOnly)).toBe(false);

    const readableMarker = [{
      role: 'user',
      content: [{
        type: 'text',
        text: 'Fallback resource: flujo://run/conv-1/video-1',
      }],
    }] as unknown as Msg[];
    expect(wireHasRunResourceUri(readableMarker)).toBe(true);
  });

  it('does not count text that only mentions the run-resource scheme as a link', () => {
    const storedResultsGuidance: Msg[] = [{
      role: 'system',
      content: '## Stored results\n- A long tool result may be replaced by a `flujo://run/…` link. Read it with `read_resource` instead of running the tool again.',
    }];
    expect(wireHasRunResourceUri(storedResultsGuidance)).toBe(false);
    expect(wireHasRunResourceUri([{ role: 'user', content: 'Read flujo://run/... links or flujo://run/ alone.' }])).toBe(false);
    expect(wireHasRunResourceUri([...storedResultsGuidance, { role: 'tool', tool_call_id: 'c1', content: 'Full result: flujo://run/conv-1/res_2' }])).toBe(true);
  });

  it('returns the input untouched when nothing is old enough to compact', () => {
    const msgs: Msg[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
      ...toolTurn('c1', 50_000),
    ];
    expect(couldCompact(msgs, { keepRecentMessages: 12 })).toBe(false);
    expect(compactForWire(msgs, { keepRecentMessages: 12 })).toBe(msgs); // identity, no copy
  });

  it('recoverably truncates an oversized OLD tool result when a resource marker exists', () => {
    const uri = 'flujo://run/conv-1/res-abc';
    const msgs: Msg[] = [
      ...toolTurn('c1', 50_000), // old, captured
      { role: 'user', content: 'next' },
      ...toolTurn('c2', 50_000), // recent
      { role: 'user', content: 'and then?' }, // recent
    ];
    const out = compactForWire(msgs, {
      keepRecentMessages: 3,
      toolResultHeadChars: 2000,
      resourceMarkers: markersFor('c1', uri),
    });

    const oldTool = out[1] as OpenAI.ChatCompletionToolMessageParam;
    expect(typeof oldTool.content).toBe('string');
    expect((oldTool.content as string).length).toBeLessThan(2200);
    expect(oldTool.content).toContain(uri);
    expect(oldTool.content).toContain('read_resource');
    expect(wireHasRunResourceUri(out)).toBe(true);

    // The recent tool result is left verbatim.
    const recentTool = out[4] as OpenAI.ChatCompletionToolMessageParam;
    expect((recentTool.content as string).length).toBe(50_000);
  });

  it('leaves an oversized OLD tool result INLINE when no marker backs it (no silent loss)', () => {
    const msgs: Msg[] = [
      ...toolTurn('c1', 50_000), // old, NOT captured
      { role: 'user', content: 'next' },
      ...toolTurn('c2', 50_000), // recent
      { role: 'user', content: 'and then?' }, // recent
    ];
    const out = compactForWire(msgs, { keepRecentMessages: 3, toolResultHeadChars: 2000 });
    expect(((out[1] as OpenAI.ChatCompletionToolMessageParam).content as string).length).toBe(50_000);
    expect(wireHasRunResourceUri(out)).toBe(false);
  });

  it('lossily truncates without a marker only when allowLossyTruncation is set', () => {
    const msgs: Msg[] = [
      ...toolTurn('c1', 50_000),
      { role: 'user', content: 'next' },
      ...toolTurn('c2', 50_000),
      { role: 'user', content: 'and then?' },
    ];
    const out = compactForWire(msgs, {
      keepRecentMessages: 3,
      toolResultHeadChars: 2000,
      allowLossyTruncation: true,
    });
    const oldTool = out[1] as OpenAI.ChatCompletionToolMessageParam;
    expect((oldTool.content as string).length).toBeLessThan(2200);
    expect(oldTool.content).toContain('truncated 48000 chars');
    expect(wireHasRunResourceUri(out)).toBe(false); // lossy notice carries no URI
  });

  it('never drops, adds, or reorders messages (tool-pair integrity)', () => {
    const msgs: Msg[] = [
      { role: 'system', content: 'sys' },
      ...toolTurn('c1', 50_000, 'thinking...'),
      ...toolTurn('c2', 50_000, 'more thinking'),
      { role: 'user', content: 'go on' },
      ...toolTurn('c3', 50_000, 'final thinking'),
    ];
    const out = compactForWire(msgs, { keepRecentMessages: 3 });

    expect(out).toHaveLength(msgs.length);
    expect(out.map((m) => m.role)).toEqual(msgs.map((m) => m.role));

    // Every assistant tool_calls turn is still followed by a matching tool result.
    for (let i = 0; i < out.length; i++) {
      const m = out[i] as OpenAI.ChatCompletionAssistantMessageParam;
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          const result = out
            .slice(i + 1)
            .find((r) => r.role === 'tool' && (r as OpenAI.ChatCompletionToolMessageParam).tool_call_id === tc.id);
          expect(result).toBeDefined();
        }
      }
    }
  });

  it('drops prose from OLD assistant turns that also carry tool_calls, keeping the calls', () => {
    const msgs: Msg[] = [
      ...toolTurn('c1', 10, 'let me download the file first'), // old
      { role: 'user', content: 'thanks' },
      ...toolTurn('c2', 10, 'now the recent one'), // recent
      { role: 'user', content: 'and then?' }, // recent
    ];
    const out = compactForWire(msgs, { keepRecentMessages: 3, dropOldAssistantProse: true });

    const oldAssistant = out[0] as OpenAI.ChatCompletionAssistantMessageParam;
    expect(oldAssistant.content).toBe('');
    expect(oldAssistant.tool_calls).toHaveLength(1); // calls survive

    const recentAssistant = out[3] as OpenAI.ChatCompletionAssistantMessageParam;
    expect(recentAssistant.content).toBe('now the recent one'); // untouched
  });

  it('leaves prose-only (no tool_calls) old assistant answers intact', () => {
    const msgs: Msg[] = [
      { role: 'assistant', content: 'Here is my earlier conclusion.' }, // old, no tool_calls
      { role: 'user', content: 'ok' },
      { role: 'user', content: 'and now?' },
      { role: 'user', content: 'still here' },
    ];
    const out = compactForWire(msgs, { keepRecentMessages: 3 });
    expect(out[0].content).toBe('Here is my earlier conclusion.');
  });

  it('respects dropOldAssistantProse: false', () => {
    const msgs: Msg[] = [
      ...toolTurn('c1', 10, 'keep this prose'),
      { role: 'user', content: 'a' },
      { role: 'user', content: 'b' },
      { role: 'user', content: 'c' },
    ];
    const out = compactForWire(msgs, { keepRecentMessages: 3, dropOldAssistantProse: false });
    expect((out[0] as OpenAI.ChatCompletionAssistantMessageParam).content).toBe('keep this prose');
  });

  it('sends byte-identical history on the next turn while the boundary stays put (cache stability)', () => {
    // Turn N: history H. Turn N+1: the same H plus one appended user message.
    const base: Msg[] = [
      { role: 'system', content: 'sys' },
      ...toolTurn('c1', 50_000, 'p1'),
      ...toolTurn('c2', 50_000, 'p2'),
      ...toolTurn('c3', 50_000, 'p3'),
      ...toolTurn('c4', 50_000, 'p4'),
    ];
    const options = {
      keepRecentMessages: 4,
      resourceMarkers: new Map<string, ToolResourceMarker>(['c1', 'c2', 'c3', 'c4'].map(id =>
        [id, { result: { uri: `flujo://run/conv/${id}` } as RunResourceEntry }])),
    };
    const turnN = compactForWire(base, options);
    const turnN1 = compactForWire([...base, { role: 'user', content: 'more' }], options);

    expect(turnN.some((message, index) => JSON.stringify(message) !== JSON.stringify(base[index]))).toBe(true);
    for (let i = 0; i < turnN.length; i++) {
      expect(JSON.stringify(turnN1[i])).toBe(JSON.stringify(turnN[i]));
    }
  });

  describe('compactRecentToolResults (context-overflow emergency fit)', () => {
    it('shrinks an oversized RECENT tool result to a size-naming URI marker', () => {
      const uri = 'flujo://run/conv-2/res-recent';
      // A short history whose ONLY message is a fat recent tool result — the
      // exact shape that overflows the window without compactForWire helping,
      // because it is inside the recent tail AND below keepRecentMessages.
      const msgs: Msg[] = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'search everything' },
        ...toolTurn('c1', 400_000),
      ];
      // Normal compaction is a no-op here (nothing is old enough).
      expect(compactForWire(msgs, { keepRecentMessages: 12 })).toBe(msgs);

      const out = compactForWire(msgs, {
        keepRecentMessages: 12,
        toolResultHeadChars: 2000,
        compactRecentToolResults: true,
        resourceMarkers: markersFor('c1', uri),
      });
      const tool = out[3] as OpenAI.ChatCompletionToolMessageParam;
      expect((tool.content as string).length).toBeLessThan(2300);
      expect(tool.content).toContain(uri);
      expect(tool.content).toContain('read_resource');
      expect(tool.content).toContain('400000'); // full size announced
      expect(wireHasRunResourceUri(out)).toBe(true);
    });

    it('lossily truncates a recent oversized result when emergency + lossy and no marker', () => {
      const msgs: Msg[] = [
        { role: 'user', content: 'go' },
        ...toolTurn('c1', 400_000),
      ];
      const out = compactForWire(msgs, {
        keepRecentMessages: 12,
        toolResultHeadChars: 2000,
        compactRecentToolResults: true,
        allowLossyTruncation: true,
      });
      const tool = out[2] as OpenAI.ChatCompletionToolMessageParam;
      expect((tool.content as string).length).toBeLessThan(2300);
      expect(tool.content).toContain('truncated 398000 chars');
      expect(wireHasRunResourceUri(out)).toBe(false);
    });

    it('does NOT touch recent tool results without the flag (normal turns)', () => {
      const msgs: Msg[] = [
        { role: 'user', content: 'go' },
        ...toolTurn('c1', 400_000),
      ];
      const out = compactForWire(msgs, {
        keepRecentMessages: 12,
        allowLossyTruncation: true,
        resourceMarkers: markersFor('c1', 'flujo://run/x/y'),
      });
      // keepRecentMessages(12) > length(3): identity, verbatim.
      expect(out).toBe(msgs);
      expect(((msgs[2] as OpenAI.ChatCompletionToolMessageParam).content as string).length).toBe(400_000);
    });
  });

  it('mirrors the reported conversation: fat downloads stop riding along', () => {
    // Reproduces cc894ecd…: two large "downloaded file" tool results early in a
    // long tool-calling run, then many more turns. On the wire they should shrink.
    const msgs: Msg[] = [
      { role: 'system', content: 'You are a coding agent.' },
      { role: 'user', content: 'Fix the flow folder bug.' },
      ...toolTurn('dl1', 49_838, 'downloading main file'),
      ...toolTurn('dl2', 28_324, 'downloading second file'),
    ];
    // simulate 20 more small tool turns
    for (let i = 0; i < 20; i++) msgs.push(...toolTurn(`t${i}`, 400, `step ${i}`));

    // Both fat downloads were auto-captured (≥ 8192 chars), so markers exist.
    const markers = new Map<string, ToolResourceMarker>([
      ['dl1', { result: { uri: 'flujo://run/cc894ecd/dl1' } as RunResourceEntry }],
      ['dl2', { result: { uri: 'flujo://run/cc894ecd/dl2' } as RunResourceEntry }],
    ]);

    const before = JSON.stringify(msgs).length;
    const out = compactForWire(msgs, {
      keepRecentMessages: 12,
      toolResultHeadChars: 2000,
      resourceMarkers: markers,
    });
    const after = JSON.stringify(out).length;

    // The two fat downloads are old (far outside the recent 12) → truncated,
    // each keeping a dereferenceable URI.
    expect(after).toBeLessThan(before);
    expect(before - after).toBeGreaterThan(70_000); // ~ the two blobs minus heads
    expect(wireHasRunResourceUri(out)).toBe(true);
  });

  // Issue #286: a short-but-tool-heavy conversation (a single user message that
  // fans out into a few MCP tool turns) never crosses the historical 12-message
  // window, so it got NO compaction and re-sent every fat tool result each turn.
  // A lower configurable window lets those runs benefit from wire-only shrinking.
  describe('configurable recent window (issue #286)', () => {
    const uri = 'flujo://run/conv-286/dl';
    // 8 messages: system + user + 3 tool turns (assistant+tool each). One fat.
    const shortToolHeavy = (): Msg[] => [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'do the thing' },
      ...toolTurn('dl', 50_000),   // messages 2..3 — fat, captured
      ...toolTurn('c2', 300, 'a'), // messages 4..5
      ...toolTurn('c3', 300, 'b'), // messages 6..7 — recent tail
    ];

    it('leaves the short history untouched at the default window of 12', () => {
      const msgs = shortToolHeavy();
      expect(couldCompact(msgs, { keepRecentMessages: 12 })).toBe(false);
      expect(compactForWire(msgs, { keepRecentMessages: 12, resourceMarkers: markersFor('dl', uri) })).toBe(msgs);
    });

    it('compacts the same fat OLD tool result once the window is lowered to 4', () => {
      // 8 messages (indices 0..7). window=4 keeps indices 4..7 verbatim; the fat
      // tool result at index 3 is now OLD and eligible for wire-only shrinking.
      const msgs = shortToolHeavy();
      expect(couldCompact(msgs, { keepRecentMessages: 4 })).toBe(true);
      const before = JSON.stringify(msgs).length;
      const out = compactForWire(msgs, {
        keepRecentMessages: 4,
        toolResultHeadChars: 2000,
        resourceMarkers: markersFor('dl', uri),
      });
      const after = JSON.stringify(out).length;
      expect(after).toBeLessThan(before);
      expect(before - after).toBeGreaterThan(40_000);
      expect(wireHasRunResourceUri(out)).toBe(true);
      // Same length/order/roles preserved (tool-pair integrity).
      expect(out.length).toBe(msgs.length);
      expect(out.map((m) => m.role)).toEqual(msgs.map((m) => m.role));
    });
  });
});

describe('cache-stable compaction boundary (issues #1497, #1500)', () => {
  const markers = new Map<string, ToolResourceMarker>();
  const growing = (turns: number) => {
    const history: Msg[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'go' }];
    for (let turn = 0; turn < turns; turn++) {
      history.push(...toolTurn(`call-${turn}`, 6_000));
      markers.set(`call-${turn}`, { result: { uri: `flujo://run/conv/call-${turn}` } as RunResourceEntry });
    }
    return history;
  };

  it('moves the boundary in whole steps of the recent window', () => {
    expect(compactionBoundary(12, 12)).toBe(0);
    expect(compactionBoundary(23, 12)).toBe(0);
    expect(compactionBoundary(24, 12)).toBe(12);
    expect(compactionBoundary(35, 12)).toBe(12);
    expect(compactionBoundary(36, 12)).toBe(24);
    expect(compactionBoundary(8, 4)).toBe(4);
    expect(compactionBoundary(3, 12)).toBe(0);
  });

  it('never shrinks a message the provider already has cached, except when the boundary steps', () => {
    const options = { keepRecentMessages: 12, toolResultHeadChars: 2_000, resourceMarkers: markers };
    let previous: Msg[] | undefined;
    let turnsThatRewroteSentMessages = 0;
    const turns = 60;
    for (let turn = 1; turn <= turns; turn++) {
      const sent = compactForWire(growing(turn), options);
      if (previous && previous.some((message, index) => JSON.stringify(message) !== JSON.stringify(sent[index]))) {
        turnsThatRewroteSentMessages++;
      }
      previous = sent;
    }
    // Each turn adds two messages and the boundary steps every 12, so about one
    // turn in six rewrites history. Moving with every message rewrote it on
    // almost every turn once past the window.
    expect(turnsThatRewroteSentMessages).toBeLessThanOrEqual(Math.ceil((turns * 2) / 12));
  });

  it('keeps the verbatim window between one and two steps long', () => {
    for (let turn = 1; turn <= 40; turn++) {
      const history = growing(turn);
      const boundary = compactionBoundary(history.length, 12);
      if (boundary === 0) continue;
      const verbatim = history.length - boundary;
      expect(verbatim).toBeGreaterThanOrEqual(12);
      expect(verbatim).toBeLessThan(24);
    }
  });
});
