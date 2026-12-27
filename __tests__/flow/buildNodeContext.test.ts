/**
 * execution-core-v2 context layering:
 *  - buildNodeContext shapes the node's THREADED history (written back to
 *    SharedState). It must be LOSSLESS w.r.t. non-system messages — only the
 *    system message is swapped for the node's own. (A regression here erases
 *    conversation history, e.g. a prior node's handoff turn.)
 *  - stripHandoffPlumbing is the WIRE filter (what the model sees): it removes
 *    handoff plumbing so a node handed off to sees a clean conversation, while
 *    leaving real tool pairs and agent-loop history intact.
 *  - toApiMessages is the full provider-boundary mapping: stripHandoffPlumbing
 *    plus removal of every FLUJO-internal field. Strict OpenAI-compatible
 *    backends reject requests whose messages carry unknown fields with a
 *    generic "400 Bad Request" (seen via Requesty), so nothing beyond the
 *    OpenAI spec may survive this mapping.
 */
import { buildNodeContext, stripHandoffPlumbing, toApiMessages, scopeMessagesForInput, collapseNodeOutputs, deriveModelInputView } from '@/backend/execution/flow/buildNodeContext';
import type { FlujoChatMessage } from '@/shared/types/chat';

const sys = (content: string, id = content): FlujoChatMessage =>
  ({ role: 'system', content, id, timestamp: 1 } as FlujoChatMessage);
const user = (content: string, id = content): FlujoChatMessage =>
  ({ role: 'user', content, id, timestamp: 1 } as FlujoChatMessage);
const assistant = (content: string, id = content): FlujoChatMessage =>
  ({ role: 'assistant', content, id, timestamp: 1 } as FlujoChatMessage);
const handoffAssistant = (id: string, callId: string): FlujoChatMessage =>
  ({
    role: 'assistant',
    content: '',
    id,
    timestamp: 1,
    tool_calls: [{ id: callId, type: 'function', function: { name: 'handoff_to_nodeB', arguments: '{}' } }],
  } as FlujoChatMessage);
const toolResult = (id: string, callId: string, content = 'r'): FlujoChatMessage =>
  ({ role: 'tool', tool_call_id: callId, content, id, timestamp: 1 } as FlujoChatMessage);
const toolCallAssistant = (id: string, callId: string): FlujoChatMessage =>
  ({
    role: 'assistant',
    content: '',
    id,
    timestamp: 1,
    tool_calls: [{ id: callId, type: 'function', function: { name: 'mcp_search_abc', arguments: '{}' } }],
  } as FlujoChatMessage);

describe('buildNodeContext (history — lossless except system swap)', () => {
  it('puts the node system first, drops old system, KEEPS all other messages (incl. handoff plumbing)', () => {
    const nodeSystem = sys('NODE', 'node-sys');
    const messages: FlujoChatMessage[] = [
      sys('old system', 'old-sys'),
      user('research cats', 'u1'),
      handoffAssistant('a-handoff', 'call-1'),
      toolResult('t-handoff', 'call-1', '{"status":"Handoff processed"}'),
    ];

    const out = buildNodeContext(messages, nodeSystem);

    // History must NOT lose the handoff turn/result — only the old system goes.
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a-handoff', 't-handoff']);
    expect(out.some((m) => m.id === 'old-sys')).toBe(false);
  });

  it('returns just the node system message for an empty conversation', () => {
    const nodeSystem = sys('NODE', 'node-sys');
    expect(buildNodeContext([], nodeSystem)).toEqual([nodeSystem]);
  });
});

describe('stripHandoffPlumbing (wire view — clean for the model)', () => {
  it('drops a PURE-ROUTING handoff turn (no text), its tool result, and the "Continue" nudge', () => {
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('research cats', 'u1'),
      handoffAssistant('a-handoff', 'call-1'),
      toolResult('t-handoff', 'call-1', '{"status":"Handoff processed"}'),
      user('The handoff was successful. Continue', 'cont'),
    ];

    const out = stripHandoffPlumbing(messages);

    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1']);
    expect(out[out.length - 1]).toMatchObject({ role: 'user', content: 'research cats' });
  });

  it('KEEPS the handoff turn\'s text as a plain assistant turn (the turn boundary; plan §10.1a)', () => {
    // Regression: "call 3 tools" then "call 2 more" → model did 5. The departing
    // agent's summary text is the receiving model's "previous turn is done" cue;
    // only the handoff mechanics may be stripped, never the prose.
    const handoffWithSummary: FlujoChatMessage = {
      role: 'assistant',
      content: 'I called two tools as requested: 1. echo 2. get-sum',
      id: 'a-summary',
      timestamp: 1,
      tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'handoff_to_nodeB', arguments: '{}' } }],
    } as FlujoChatMessage;
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('call two tools', 'u1'),
      handoffWithSummary,
      toolResult('t-handoff', 'call-1', '{"status":"Handoff processed"}'),
      user('call three more', 'u2'),
    ];

    const out = stripHandoffPlumbing(messages);

    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a-summary', 'u2']);
    const kept = out.find((m) => m.id === 'a-summary')!;
    expect(kept.content).toBe('I called two tools as requested: 1. echo 2. get-sum');
    // No dangling handoff call on the wire.
    expect((kept as any).tool_calls).toBeUndefined();
    // The input message was not mutated (threaded history keeps its tool_calls).
    expect((handoffWithSummary as any).tool_calls).toHaveLength(1);
  });

  it('keeps REAL tool calls made in the same turn as a handoff (strips only the handoff call)', () => {
    const mixedTurn: FlujoChatMessage = {
      role: 'assistant',
      content: '',
      id: 'a-mixed',
      timestamp: 1,
      tool_calls: [
        { id: 'call-real', type: 'function', function: { name: 'mcp_search_abc', arguments: '{}' } },
        { id: 'call-hand', type: 'function', function: { name: 'handoff_to_nodeB', arguments: '{}' } },
      ],
    } as FlujoChatMessage;
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('q', 'u1'),
      mixedTurn,
      toolResult('t-real', 'call-real', 'results'),
      toolResult('t-hand', 'call-hand', '{"status":"Handoff processed"}'),
    ];

    const out = stripHandoffPlumbing(messages);

    // The real pair survives; the handoff call + its result vanish.
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a-mixed', 't-real']);
    const kept = out.find((m) => m.id === 'a-mixed')!;
    expect((kept as any).tool_calls).toHaveLength(1);
    expect((kept as any).tool_calls[0].id).toBe('call-real');
  });

  it('keeps real (non-handoff) tool-call/result pairs intact (agent loop safe)', () => {
    const realAssistant: FlujoChatMessage = {
      role: 'assistant',
      content: '',
      id: 'a-tool',
      timestamp: 1,
      tool_calls: [{ id: 'call-x', type: 'function', function: { name: 'mcp_search_abc', arguments: '{}' } }],
    } as FlujoChatMessage;
    const messages = [sys('NODE', 'node-sys'), user('q', 'u1'), realAssistant, toolResult('t-tool', 'call-x', 'results')];

    const out = stripHandoffPlumbing(messages);

    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a-tool', 't-tool']);
  });

  it('leaves a plain conversation untouched', () => {
    const messages = [sys('NODE', 'node-sys'), user('hi', 'u1'), assistant('hello', 'a1'), user('more', 'u2')];
    expect(stripHandoffPlumbing(messages).map((m) => m.id)).toEqual(['node-sys', 'u1', 'a1', 'u2']);
  });
});

describe('scopeMessagesForInput (process node inputMode — WIRE view only)', () => {
  it("'full-history' (and undefined) returns the messages unchanged", () => {
    const messages = [sys('NODE', 'node-sys'), user('a', 'u1'), assistant('b', 'a1'), user('c', 'u2')];
    expect(scopeMessagesForInput(messages, 'full-history')).toBe(messages);
    expect(scopeMessagesForInput(messages, undefined)).toBe(messages);
  });

  it("'latest-message' keeps the system message plus the last user message (nothing after it)", () => {
    const messages = [sys('NODE', 'node-sys'), user('old', 'u1'), assistant('done', 'a1'), user('current', 'u2')];
    const out = scopeMessagesForInput(messages, 'latest-message');
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u2']);
  });

  it("'latest-message' keeps the last user message AND the last assistant response", () => {
    const messages = [sys('NODE', 'node-sys'), user('old', 'u1'), assistant('done', 'a1'), user('current', 'u2'), assistant('reply', 'a2')];
    const out = scopeMessagesForInput(messages, 'latest-message');
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u2', 'a2']);
  });

  it("'latest-message' compresses several settled turns since the last user message to just the LAST assistant", () => {
    // A single user turn followed by several nodes each appending their output
    // (orchestrator → worker chain). Only the latest assistant survives; the
    // intermediate ones are dropped.
    const messages = [
      sys('NODE', 'node-sys'),
      user('task', 'u1'),
      assistant('A output', 'a1'),
      assistant('B output', 'a2'),
      assistant('C output', 'a3'),
    ];
    const out = scopeMessagesForInput(messages, 'latest-message');
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a3']);
  });

  it("'latest-message' keeps the answer of every job of the last step, and nothing of the step before", () => {
    const job = (id: string, laneIndex: number, laneCount: number) => ({
      ...assistant(id), subflowResult: { subflowId: 'child', laneIndex, laneCount, status: 'completed' },
    }) as FlujoChatMessage;
    const messages = [
      sys('NODE', 'node-sys'), user('task', 'u1'),
      job('first step, job 1', 0, 2), job('first step, job 2', 1, 2),
      job('job 1', 0, 3), job('job 2', 1, 3), job('job 3', 2, 3),
    ];
    expect(scopeMessagesForInput(messages, 'latest-message').map((m) => m.id)).toEqual(['node-sys', 'u1', 'job 1', 'job 2', 'job 3']);
  });

  it("'latest-message' includes the in-flight tool exchange that follows the last user message", () => {
    // Mid tool-loop re-entry: the assistant tool call + its result come after the
    // current user turn and must survive so the model can continue the loop.
    const messages = [
      sys('NODE', 'node-sys'),
      user('old', 'u1'),
      assistant('done', 'a1'),
      user('current', 'u2'),
      toolCallAssistant('a2', 'call-1'),
      toolResult('t2', 'call-1'),
    ];
    const out = scopeMessagesForInput(messages, 'latest-message');
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u2', 'a2', 't2']);
  });

  it("'latest-message' falls back to the full list when there is no user message", () => {
    const messages = [sys('NODE', 'node-sys'), assistant('b', 'a1')];
    expect(scopeMessagesForInput(messages, 'latest-message')).toBe(messages);
  });

  it("'isolated' drops the conversation and sends the isolated prompt as the user message", () => {
    const messages = [sys('NODE', 'node-sys'), user('old', 'u1'), assistant('done', 'a1')];
    const out = scopeMessagesForInput(messages, 'isolated', 'do the thing');
    expect(out.map((m) => m.role)).toEqual(['system', 'user']);
    expect(out[0].content).toBe('NODE');
    expect(out[1]).toMatchObject({ role: 'user', content: 'do the thing' });
  });

  it("'isolated' keeps the current in-flight tool tail so a tool-using isolated node can loop", () => {
    // On re-entry the history is [prior settled turns, assistant(tool_calls), tool].
    // The isolated prompt is re-seeded and the unresolved tail preserved.
    const messages = [
      sys('NODE', 'node-sys'),
      user('old', 'u1'),
      assistant('settled', 'a1'),
      toolCallAssistant('a2', 'call-1'),
      toolResult('t2', 'call-1'),
    ];
    const out = scopeMessagesForInput(messages, 'isolated', 'task');
    expect(out.map((m) => m.id ?? m.role)).toEqual(['node-sys', 'isolated-input', 'a2', 't2']);
    expect(out[1]).toMatchObject({ role: 'user', content: 'task' });
  });

  it("'isolated' with a settled conversation has no tail (just system + isolated user)", () => {
    const messages = [
      sys('NODE', 'node-sys'),
      user('old', 'u1'),
      toolCallAssistant('a1', 'call-1'),
      toolResult('t1', 'call-1'),
      assistant('final answer', 'a2'), // loop ended → settled
    ];
    const out = scopeMessagesForInput(messages, 'isolated', 'task');
    expect(out.map((m) => m.role)).toEqual(['system', 'user']);
    expect(out[1].content).toBe('task');
  });

  it("'isolated' tolerates a missing prompt (empty user message)", () => {
    const messages = [sys('NODE', 'node-sys'), user('old', 'u1')];
    const out = scopeMessagesForInput(messages, 'isolated');
    expect(out[1]).toMatchObject({ role: 'user', content: '' });
  });
});

describe("collapseNodeOutputs (process node outputMode 'latest-message' — WIRE view only)", () => {
  const fromNode = (m: FlujoChatMessage, nodeId: string): FlujoChatMessage =>
    ({ ...m, processNodeId: nodeId } as FlujoChatMessage);

  it("collapses a settled node's tool exchange but keeps its final response", () => {
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('research cats', 'u1'),
      fromNode(toolCallAssistant('a1', 'call-1'), 'node-A'),
      fromNode(toolResult('t1', 'call-1', 'big tool payload'), 'node-A'),
      fromNode(assistant('final summary', 'a2'), 'node-A'), // settled → collapse applies
      user('next task', 'u2'),
    ];
    const out = collapseNodeOutputs(messages, new Set(['node-A']));
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a2', 'u2']);
  });

  it('only collapses the listed nodes — other nodes keep their tool pairs', () => {
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('q', 'u1'),
      fromNode(toolCallAssistant('a1', 'call-1'), 'node-A'),
      fromNode(toolResult('t1', 'call-1'), 'node-A'),
      fromNode(assistant('A done', 'a2'), 'node-A'),
      fromNode(toolCallAssistant('b1', 'call-2'), 'node-B'),
      fromNode(toolResult('t2', 'call-2'), 'node-B'),
      fromNode(assistant('B done', 'b2'), 'node-B'),
    ];
    const out = collapseNodeOutputs(messages, new Set(['node-A']));
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a2', 'b1', 't2', 'b2']);
  });

  it('NEVER touches the current in-flight tool exchange (the collapsed node can keep looping)', () => {
    // node-A is mid tool-loop: its earlier settled exchange collapses, the
    // unresolved trailing exchange must survive for the loop to continue.
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('q', 'u1'),
      fromNode(toolCallAssistant('a1', 'call-1'), 'node-A'),
      fromNode(toolResult('t1', 'call-1'), 'node-A'),
      fromNode(assistant('first answer', 'a2'), 'node-A'), // settles the first exchange
      fromNode(toolCallAssistant('a3', 'call-2'), 'node-A'),
      fromNode(toolResult('t3', 'call-2'), 'node-A'), // in-flight tail
    ];
    const out = collapseNodeOutputs(messages, new Set(['node-A']));
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a2', 'a3', 't3']);
  });

  it('drops tool results only when their call turn was dropped (no dangling pairs from legacy messages)', () => {
    // A legacy call turn WITHOUT a processNodeId cannot be attributed → it stays,
    // and so must its result, even though the result carries the collapsed node id.
    const legacyCall = toolCallAssistant('a1', 'call-1'); // no processNodeId
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('q', 'u1'),
      legacyCall,
      fromNode(toolResult('t1', 'call-1'), 'node-A'),
      fromNode(assistant('done', 'a2'), 'node-A'),
    ];
    const out = collapseNodeOutputs(messages, new Set(['node-A']));
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a1', 't1', 'a2']);
  });

  it('returns the SAME array when there is nothing to collapse', () => {
    const messages = [sys('NODE', 'node-sys'), user('q', 'u1'), fromNode(assistant('done', 'a1'), 'node-A')];
    expect(collapseNodeOutputs(messages, new Set(['node-A']))).toBe(messages);
    expect(collapseNodeOutputs(messages, new Set())).toBe(messages);
  });

  // A node that hands off never emits a plain assistant turn (a plain turn
  // would end its loop WITHOUT handing off) — its final response is the prose
  // on the handoff turn, and a collapsed node must not lose it.
  it("keeps the prose of a settled handoff turn as the node's final response", () => {
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('research cats', 'u1'),
      fromNode(toolCallAssistant('a1', 'call-1'), 'node-A'),
      fromNode(toolResult('t1', 'call-1', 'big tool payload'), 'node-A'),
      fromNode({ ...handoffAssistant('a2', 'call-2'), content: 'Research summary: cats are neat.' } as FlujoChatMessage, 'node-A'),
      fromNode(toolResult('t2', 'call-2', '{"status":"Handoff processed"}'), 'node-A'),
      fromNode(assistant('B is working', 'b1'), 'node-B'), // settles A's exchange
    ];
    const out = collapseNodeOutputs(messages, new Set(['node-A']));
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a2', 'b1']);
    const kept = out.find((m) => m.id === 'a2')!;
    expect(kept.content).toBe('Research summary: cats are neat.');
    expect((kept as { tool_calls?: unknown }).tool_calls).toBeUndefined();
  });

  it('does NOT collapse a visit that produced no text at all (only tool calls + a textless handoff)', () => {
    // Erasing it would remove the node's entire contribution from the wire —
    // later steps would see nothing of its work.
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('research cats', 'u1'),
      fromNode(toolCallAssistant('a1', 'call-1'), 'node-A'),
      fromNode(toolResult('t1', 'call-1', 'the only trace of the work'), 'node-A'),
      fromNode(handoffAssistant('a2', 'call-2'), 'node-A'), // no prose
      fromNode(toolResult('t2', 'call-2', '{"status":"Handoff processed"}'), 'node-A'),
      fromNode(assistant('B is working', 'b1'), 'node-B'),
    ];
    expect(collapseNodeOutputs(messages, new Set(['node-A']))).toBe(messages);
  });

  it("collapses per VISIT — an earlier visit's text does not license erasing a later textless visit", () => {
    // Recurring chat flow: node-A runs once per user turn. Turn 1 produced a
    // plain answer (collapses); turn 2 only made tool calls and a textless
    // handoff (must be preserved).
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('turn one', 'u1'),
      fromNode(toolCallAssistant('a1', 'call-1'), 'node-A'),
      fromNode(toolResult('t1', 'call-1'), 'node-A'),
      fromNode(assistant('first answer', 'a2'), 'node-A'),
      user('turn two', 'u2'),
      fromNode(toolCallAssistant('a3', 'call-2'), 'node-A'),
      fromNode(toolResult('t3', 'call-2'), 'node-A'),
      fromNode(handoffAssistant('a4', 'call-3'), 'node-A'), // textless terminal turn
      fromNode(toolResult('t4', 'call-3', '{"status":"Handoff processed"}'), 'node-A'),
      fromNode(assistant('B is working', 'b1'), 'node-B'),
    ];
    const out = collapseNodeOutputs(messages, new Set(['node-A']));
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a2', 'u2', 'a3', 't3', 'a4', 't4', 'b1']);
  });

  it('still drops a mid-loop turn that mixes prose with REAL tool calls (narration, not the final response)', () => {
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('q', 'u1'),
      fromNode({ ...toolCallAssistant('a1', 'call-1'), content: 'Let me search for that…' } as FlujoChatMessage, 'node-A'),
      fromNode(toolResult('t1', 'call-1'), 'node-A'),
      fromNode(assistant('the real answer', 'a2'), 'node-A'),
    ];
    const out = collapseNodeOutputs(messages, new Set(['node-A']));
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a2']);
  });

  it('composes with scopeMessagesForInput (collapse first, then input scoping)', () => {
    // A single-user-turn run: 'latest-message' inputMode alone keeps everything
    // after u1, so the collapse is what actually removes node-A's tool spam.
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('the task', 'u1'),
      fromNode(toolCallAssistant('a1', 'call-1'), 'node-A'),
      fromNode(toolResult('t1', 'call-1'), 'node-A'),
      fromNode(assistant('A final', 'a2'), 'node-A'),
    ];
    const out = scopeMessagesForInput(collapseNodeOutputs(messages, new Set(['node-A'])), 'latest-message');
    expect(out.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a2']);
  });
});

describe('toApiMessages (provider boundary — OpenAI-spec fields only)', () => {
  it('strips every FLUJO-internal field (id, timestamp, disabled, processNodeId, depth, usage)', () => {
    // Mirrors what a real threaded history carries after an agentic run:
    // ModelHandler attaches usage/processNodeId to assistant turns, every
    // message has id/timestamp.
    const assistantWithBookkeeping: FlujoChatMessage = {
      role: 'assistant',
      content: 'summary',
      id: 'a1',
      timestamp: 1,
      processNodeId: 'node-1',
      depth: 0,
      usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
      tool_calls: [{ id: 'call-x', type: 'function', function: { name: 'mcp_search_abc', arguments: '{}' } }],
    } as FlujoChatMessage;
    const toolWithBookkeeping: FlujoChatMessage = {
      role: 'tool',
      tool_call_id: 'call-x',
      content: 'results',
      id: 't1',
      timestamp: 2,
      processNodeId: 'node-1',
      disabled: false,
      toolFailed: true,
      executionOrigin: 'internal',
      changedFiles: [{ path: 'a.txt', status: 'M' }],
      answerAgainFiles: [{ path: 'earlier.txt', status: 'M', call: 7 }],
      outOfContext: true,
    } as FlujoChatMessage;
    const messages = [sys('NODE', 'node-sys'), user('q', 'u1'), assistantWithBookkeeping, toolWithBookkeeping];

    const out = toApiMessages(messages);

    // Exactly the OpenAI-spec fields survive — nothing internal.
    expect(out).toEqual([
      { role: 'system', content: 'NODE' },
      { role: 'user', content: 'q' },
      {
        role: 'assistant',
        content: 'summary',
        tool_calls: [{ id: 'call-x', type: 'function', function: { name: 'mcp_search_abc', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'call-x', content: 'results' },
    ]);
  });

  it('sends a saved MCP result to the model as its text, once (#1863)', () => {
    const payload = { path: 'C:\\Users\\Moe\\a.ts', content: 'const a = "x";\n' };
    const saved = JSON.stringify({
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
      _meta: { 'io.flujo/host-owner-scope': 'run:1' },
    });
    const message = toolResult('t1', 'call-x', saved);

    const out = toApiMessages([user('q', 'u1'), toolCallAssistant('a1', 'call-x'), message]);

    expect(out[2]).toEqual({ role: 'tool', tool_call_id: 'call-x', content: JSON.stringify(payload, null, 2) });
    expect(message.content).toBe(saved);
  });

  it('composes with stripHandoffPlumbing (handoff mechanics gone AND fields clean)', () => {
    const messages: FlujoChatMessage[] = [
      sys('NODE', 'node-sys'),
      user('q', 'u1'),
      handoffAssistant('a-handoff', 'call-1'),
      toolResult('t-handoff', 'call-1', '{"status":"Handoff processed"}'),
    ];

    const sourceIndexes: Array<number | undefined> = [];
    const out = toApiMessages(messages, false, sourceIndexes);

    expect(out).toEqual([
      { role: 'system', content: 'NODE' },
      { role: 'user', content: 'q' },
    ]);
    expect(sourceIndexes).toEqual([0, 1]);
  });

  it('does not mutate the threaded history', () => {
    const m: FlujoChatMessage = {
      role: 'assistant',
      content: 'x',
      id: 'a1',
      timestamp: 1,
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    } as FlujoChatMessage;

    toApiMessages([m]);

    expect(m.id).toBe('a1');
    expect(m.usage).toEqual({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
  });

  it('moves generated assistant media onto a user turn for the next provider', () => {
    const generated = {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Here it is.' },
        { type: 'image_url', image_url: { url: '/resource/image' } },
      ],
      media: [{
        type: 'image',
        url: '/resource/image',
        resourceUri: 'flujo://run/conv-1/image-1',
        localPath: 'C:\\artifacts\\image-1.png',
        mimeType: 'image/png',
      }],
      id: 'a-media',
      timestamp: 1,
    } as unknown as FlujoChatMessage;

    const sourceIndexes: Array<number | undefined> = [];
    expect(toApiMessages([generated], false, sourceIndexes)).toEqual([
      { role: 'assistant', content: 'Here it is.' },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              '[Media produced in the preceding turn]\n\n' +
              '[Available generated artifacts]\n- image 1 (image/png): C:\\artifacts\\image-1.png',
          },
          {
            type: 'image_url',
            image_url: { url: 'flujo://run/conv-1/image-1' },
          },
        ],
      },
    ]);
    expect(generated.media).toHaveLength(1);
    expect(Array.isArray(generated.content)).toBe(true);
    expect(sourceIndexes).toEqual([0, undefined]);
  });

  it('moves tool-produced media through a synthetic user input before the reacting assistant', () => {
    const messages = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call-image',
          type: 'function',
          function: { name: 'screenshot', arguments: '{}' },
        }],
      },
      {
        role: 'tool',
        tool_call_id: 'call-image',
        content: '[image stored as flujo://run/conv-1/tool-image]',
        media: [{
          type: 'image',
          mimeType: 'image/png',
          resourceUri: 'flujo://run/conv-1/tool-image',
          localPath: 'C:\\artifacts\\tool-image.png',
        }],
      },
      { role: 'assistant', content: 'I can see the screenshot.' },
    ] as unknown as FlujoChatMessage[];

    const out = toApiMessages(messages);

    expect(out.map(message => message.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
    expect(out[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call-image',
      content: '[image stored as flujo://run/conv-1/tool-image]',
    });
    expect(out[2]).toEqual({
      role: 'user',
      content: [
        {
          type: 'text',
          text:
            '[Media produced in the preceding turn]\n\n' +
            '[Available generated artifacts]\n- image 1 (image/png): C:\\artifacts\\tool-image.png',
        },
        {
          type: 'image_url',
          image_url: { url: 'flujo://run/conv-1/tool-image' },
        },
      ],
    });
    expect(out[3]).toEqual({ role: 'assistant', content: 'I can see the screenshot.' });
  });

  it('attaches generated video to the next real user turn without duplicating display content', () => {
    const messages = [
      {
        role: 'assistant',
        content: null,
        media: [{
          type: 'video',
          resourceUri: 'flujo://run/conv-1/video-1',
          localPath: 'C:\\artifacts\\video-1.mp4',
          url: '/resource/video',
          mimeType: 'video/mp4',
        }],
        id: 'a-video',
        timestamp: 1,
      },
      user('What happens in this clip?', 'u-video'),
    ] as FlujoChatMessage[];

    expect(toApiMessages(messages)).toEqual([
      { role: 'assistant', content: null },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              'What happens in this clip?\n\n' +
              '[Available generated artifacts]\n- video 1 (video/mp4): C:\\artifacts\\video-1.mp4',
          },
          {
            type: 'video_url',
            video_url: {
              url: 'flujo://run/conv-1/video-1',
              mime_type: 'video/mp4',
            },
          },
        ],
      },
    ]);
  });
});

describe('deriveModelInputView (debugger model-input explanation — issue #153)', () => {
  // Strip FLUJO-internal fields exactly like toApiMessages, so a snapshot's
  // wire view can be compared byte-for-byte against what the provider receives.
  const stripInternal = (msgs: FlujoChatMessage[]) =>
    msgs.map(({ id, timestamp, disabled, processNodeId, depth, usage, ...rest }) => rest);

  const toolCallTurn = (id: string, callId: string, nodeId: string, content = ''): FlujoChatMessage =>
    ({
      role: 'assistant',
      content,
      id,
      timestamp: 1,
      processNodeId: nodeId,
      tool_calls: [{ id: callId, type: 'function', function: { name: 'mcp_x', arguments: '{}' } }],
    } as FlujoChatMessage);
  const nodeToolResult = (id: string, callId: string, nodeId: string): FlujoChatMessage =>
    ({ role: 'tool', tool_call_id: callId, content: 'res', id, timestamp: 1, processNodeId: nodeId } as FlujoChatMessage);
  const nodeAssistant = (content: string, id: string, nodeId: string): FlujoChatMessage =>
    ({ role: 'assistant', content, id, timestamp: 1, processNodeId: nodeId } as FlujoChatMessage);

  it('marks every non-system message as SENT when nothing is folded/scoped/stripped', () => {
    const threaded = [sys('NODE', 'node-sys'), user('hi', 'u1'), assistant('hello', 'a1')];
    const snap = deriveModelInputView({
      threaded,
      foldedView: threaded,
      scopedView: threaded,
      systemContent: 'NODE',
      inputMode: 'full-history',
    });

    expect(snap.systemMessage).toEqual({ content: 'NODE' });
    expect(snap.provenance.map((p) => [p.id, p.status])).toEqual([
      ['node-sys', 'system'],
      ['u1', 'sent'],
      ['a1', 'sent'],
    ]);
    expect(snap.counts).toEqual({ threaded: 3, sent: 2, folded: 0, scopedOut: 0, handoffStripped: 0 });
    // The SENT wire view must exactly equal what toApiMessages sends.
    expect(stripInternal(snap.wireMessages)).toEqual(toApiMessages(threaded));
  });

  it('classifies handoff plumbing as HANDOFF-STRIPPED (and matches toApiMessages)', () => {
    const threaded = [
      sys('NODE', 'node-sys'),
      user('task', 'u1'),
      handoffAssistant('a-ho', 'call-1'), // pure routing, no text
      toolResult('t-ho', 'call-1', '{}'),
    ];
    const snap = deriveModelInputView({
      threaded,
      foldedView: threaded,
      scopedView: threaded,
      systemContent: 'NODE',
      inputMode: 'full-history',
    });

    expect(snap.provenance.map((p) => [p.id, p.status])).toEqual([
      ['node-sys', 'system'],
      ['u1', 'sent'],
      ['a-ho', 'handoff-stripped'],
      ['t-ho', 'handoff-stripped'],
    ]);
    expect(snap.counts.handoffStripped).toBe(2);
    expect(snap.counts.sent).toBe(1);
    expect(stripInternal(snap.wireMessages)).toEqual(toApiMessages(threaded));
  });

  it('classifies a collapsed node output as FOLDED', () => {
    const threaded = [
      sys('NODE', 'node-sys'),
      user('q', 'u1'),
      toolCallTurn('a-call', 'c1', 'nodeX'),
      nodeToolResult('t1', 'c1', 'nodeX'),
      nodeAssistant('done', 'a-final', 'nodeX'),
    ];
    const foldedView = collapseNodeOutputs(threaded, new Set(['nodeX']));
    // Sanity: the settled tool exchange was dropped, the text response survived.
    expect(foldedView.map((m) => m.id)).toEqual(['node-sys', 'u1', 'a-final']);

    const snap = deriveModelInputView({
      threaded,
      foldedView,
      scopedView: foldedView,
      systemContent: 'NODE',
      inputMode: 'full-history',
    });

    expect(snap.provenance.map((p) => [p.id, p.status])).toEqual([
      ['node-sys', 'system'],
      ['u1', 'sent'],
      ['a-call', 'folded'],
      ['t1', 'folded'],
      ['a-final', 'sent'],
    ]);
    expect(snap.counts).toMatchObject({ folded: 2, sent: 2 });
    expect(stripInternal(snap.wireMessages)).toEqual(toApiMessages(foldedView));
  });

  it('sends a tool result of another machine without the note the chat shows for it', () => {
    const stayed = { id: 't1', timestamp: 1, role: 'tool', tool_call_id: 'c1', content: 'The result of this tool stayed on Fly.io 1.',
      fleetText: { code: 'result-stayed', machineName: 'Fly.io 1' } } as Parameters<typeof toApiMessages>[0][number];
    expect(toApiMessages([stayed])).toEqual([{ role: 'tool', tool_call_id: 'c1', content: 'The result of this tool stayed on Fly.io 1.' }]);
  });

  it('classifies inputMode narrowing as SCOPED-OUT', () => {
    const threaded = [
      sys('NODE', 'node-sys'),
      user('old', 'u1'),
      assistant('old-reply', 'a1'),
      user('recent', 'u2'),
      assistant('reply', 'a2'),
    ];
    const scopedView = scopeMessagesForInput(threaded, 'latest-message');
    expect(scopedView.map((m) => m.id)).toEqual(['node-sys', 'u2', 'a2']);

    const snap = deriveModelInputView({
      threaded,
      foldedView: threaded,
      scopedView,
      systemContent: 'NODE',
      inputMode: 'latest-message',
    });

    expect(snap.provenance.map((p) => [p.id, p.status])).toEqual([
      ['node-sys', 'system'],
      ['u1', 'scoped-out'],
      ['a1', 'scoped-out'],
      ['u2', 'sent'],
      ['a2', 'sent'],
    ]);
    expect(snap.counts).toMatchObject({ scopedOut: 2, sent: 2 });
    expect(stripInternal(snap.wireMessages)).toEqual(toApiMessages(scopedView));
  });

  it('carries conversation content only — no credentials — and a null system when absent', () => {
    const threaded = [user('hi', 'u1')];
    const snap = deriveModelInputView({
      threaded,
      foldedView: threaded,
      scopedView: threaded,
      systemContent: null,
    });
    expect(snap.systemMessage).toBeNull();
    const serialized = JSON.stringify(snap);
    expect(serialized).not.toMatch(/apiKey|api_key|Authorization/i);
  });
});

// --- Mid-run steering ---------------------------------------------------------
// A user message injected into a run that is already in flight must reach the
// model that is currently working, whatever that node's inputMode is: dropping a
// correction because the node happens to be `isolated` would make steering
// silently do nothing. It must also not disturb the node's in-flight tool loop —
// the injected message lands at the END of the history, which is exactly where
// currentToolTail looks for the unresolved exchange.
const injected = (content: string, id = content): FlujoChatMessage =>
  ({ role: 'user', content, id, timestamp: 1, injected: true } as FlujoChatMessage);

describe('scopeMessagesForInput (mid-run steering injections)', () => {
  it('appends the injection under `isolated`, where the prior conversation is dropped', () => {
    const messages: FlujoChatMessage[] = [
      sys('S', 's'),
      user('original task', 'u1'),
      assistant('working on it', 'a1'),
      injected('stop, do X instead', 'i1'),
    ];

    const out = scopeMessagesForInput(messages, 'isolated', 'the isolated prompt');

    expect(out.map((m) => m.id)).toEqual(['s', 'isolated-input', 'i1']);
  });

  it('appends the injection under `latest-message`', () => {
    const messages: FlujoChatMessage[] = [
      sys('S', 's'),
      user('u', 'u1'),
      assistant('a', 'a1'),
      injected('correction', 'i1'),
    ];

    const out = scopeMessagesForInput(messages, 'latest-message');

    expect(out.map((m) => m.id)).toEqual(['s', 'u1', 'a1', 'i1']);
  });

  it('does not let a trailing injection hide an in-flight tool exchange', () => {
    // Mid tool loop: the node has called a tool and has its result, and a
    // steering message arrives. The node must still see its own loop — without
    // peeling the injection first, currentToolTail reads the trailing user
    // message as "settled" and the exchange disappears from the wire.
    const messages: FlujoChatMessage[] = [
      sys('S', 's'),
      user('u', 'u1'),
      toolCallAssistant('a-call', 'call-1'),
      toolResult('t-1', 'call-1'),
      injected('actually search for Y', 'i1'),
    ];

    const out = scopeMessagesForInput(messages, 'latest-message');

    expect(out.map((m) => m.id)).toEqual(['s', 'u1', 'a-call', 't-1', 'i1']);
  });

  it('keeps a collapsed node from folding away a live exchange under an injection', () => {
    const messages: FlujoChatMessage[] = [
      user('u', 'u1'),
      { ...toolCallAssistant('a-call', 'call-1'), processNodeId: 'node-A' } as FlujoChatMessage,
      { ...toolResult('t-1', 'call-1'), processNodeId: 'node-A' } as FlujoChatMessage,
      injected('correction', 'i1'),
    ];

    // node-A's exchange is still in flight, so it must survive the fold.
    const out = collapseNodeOutputs(messages, new Set(['node-A']));

    expect(out.map((m) => m.id)).toEqual(['u1', 'a-call', 't-1', 'i1']);
  });

  it.each(['isolated', 'latest-message'] as const)('keeps the correction for the tool rounds that follow it (%s)', (mode) => {
    const messages = [
      { role: 'user', content: 'Write', id: 'u1', timestamp: 1 },
      { role: 'assistant', content: 'Draft', id: 'a1', timestamp: 1 },
      injected('Friendlier', 'i1'),
      { role: 'assistant', content: '', id: 'a2', timestamp: 1, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
      { role: 'tool', content: 'ok', tool_call_id: 'c1', id: 't1', timestamp: 1 },
    ] as FlujoChatMessage[];

    expect(scopeMessagesForInput(messages, mode, 'Write to Ben').map(({ id }) => id))
      .toEqual(mode === 'isolated' ? ['isolated-input', 'i1', 'a2', 't1'] : ['u1', 'a1', 'i1', 'a2', 't1']);
  });

  it('strips the internal `injected` flag at the provider boundary', () => {
    const out = toApiMessages([injected('correction', 'i1')]);

    expect(out).toEqual([{ role: 'user', content: 'correction' }]);
  });
});
