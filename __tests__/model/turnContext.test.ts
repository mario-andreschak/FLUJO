import type { FlujoChatMessage } from '@/shared/types/chat';
import { toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { requestFill, type ContextBudget } from '@/backend/execution/flow/context/budget';
import { appendToArchive, MAX_CHILDREN, MAX_LEAF_BYTES, writeArchiveTree, type ArchiveEntry, type ArchiveNode, type PersistArchiveNode } from '@/backend/execution/flow/context/archive';
import { validateContextCheckpoints, type ContextCheckpoint, type PreparedFold } from '@/backend/execution/flow/context/checkpoint';
import { buildTurnContext, CONTEXT_CHECKPOINT_ID, prepareFold, type TurnContextDeps } from '@/backend/execution/flow/context/turnContext';
import { oneLine } from '@/backend/execution/flow/context/turns';
import { COMPACTION_SUMMARY_MARKER } from '@/backend/execution/flow/handlers/summarizingCompaction';

let sequence = 0;
const at = () => 1_700_000_000_000 + sequence * 1_000;
const id = (kind: string) => `${kind}-${++sequence}`;

const system = (content = 'You are a careful agent.'): FlujoChatMessage => ({ id: id('system'), role: 'system', content, timestamp: at() });
const user = (content: string): FlujoChatMessage => ({ id: id('user'), role: 'user', content, timestamp: at() });
const reply = (content: string): FlujoChatMessage => ({ id: id('reply'), role: 'assistant', content, timestamp: at() });

/** One step: a tool call and its result. */
function step(result: string, name = 'read_file'): FlujoChatMessage[] {
  const call = id('call');
  return [
    { id: id('assistant'), role: 'assistant', content: '', timestamp: at(),
      tool_calls: [{ id: call, type: 'function', function: { name, arguments: JSON.stringify({ path: `src/${call}.ts` }) } }] },
    { id: id('tool'), role: 'tool', tool_call_id: call, content: result, timestamp: at() },
  ];
}

function turn(request: string, steps: number, resultChars: number): FlujoChatMessage[] {
  const messages = [user(request)];
  for (let index = 0; index < steps; index++) messages.push(...step(`result ${index} `.padEnd(resultChars, 'x')));
  messages.push(reply(`Done with "${request.slice(0, 40)}".`));
  return messages;
}

/** A budget counted in characters of the provider request, so sizes in tests are exact. */
function characterBudget(limit: number): ContextBudget {
  return { limits: [{ name: 'model-window', limit, measure: messages => JSON.stringify(messages).length }] };
}

function wireFill(budget: ContextBudget, wire: FlujoChatMessage[]): number {
  return requestFill(budget, toApiMessages(wire));
}

/** Every tool result follows its call and every call has its result. */
function expectWellFormed(wire: readonly FlujoChatMessage[]) {
  const open = new Set<string>();
  for (const message of wire) {
    if (message.role === 'tool') {
      expect(open.has(message.tool_call_id)).toBe(true);
      open.delete(message.tool_call_id);
    } else {
      expect(open.size).toBe(0);
    }
    if (message.role === 'assistant') for (const call of message.tool_calls ?? []) open.add(call.id);
  }
}

describe('turn-based context', () => {
  beforeEach(() => { sequence = 0; });

  it('sends the history untouched while it fits', async () => {
    const messages = [system(), ...turn('Read the config', 3, 200)];
    const result = await buildTurnContext({ messages, budget: characterBudget(100_000) });
    expect(result.wire).toBe(messages);
    expect(result.rolled).toBe(false);
    expect(result.checkpoint).toBeUndefined();
  });

  it('folds whole turns into a checkpoint once the request passes three quarters of the budget', async () => {
    const messages = [system()];
    for (let index = 0; index < 40; index++) messages.push(...turn(`Task ${index}: check module ${index}`, 4, 400));
    const budget = characterBudget(60_000);
    expect(wireFill(budget, messages)).toBeGreaterThan(1);

    const result = await buildTurnContext({ messages, budget });

    expect(result.rolled).toBe(true);
    expect(result.fillAfter).toBeLessThanOrEqual(0.75);
    expect(result.wire[0]).toBe(messages[0]);
    expect(result.wire[2].id).toBe(CONTEXT_CHECKPOINT_ID);
    expect(String(result.wire[2].content)).toContain(COMPACTION_SUMMARY_MARKER);
    const firstKept = result.wire[3];
    expect(firstKept.role).toBe('user');
    const lastFolded = messages.slice(0, messages.indexOf(firstKept)).filter(message => message.role === 'user').at(-1)!;
    expect(String(result.wire[2].content)).toContain(String(lastFolded.content));
    expect(result.checkpoint!.open).toBeUndefined();
    expect(result.wire.at(-1)).toBe(messages.at(-1));
    expectWellFormed(result.wire.slice(3));
  });

  it('keeps the request prefix byte for byte between folds', async () => {
    const budget = characterBudget(60_000);
    const messages = [system()];
    for (let index = 0; index < 40; index++) messages.push(...turn(`Task ${index}`, 4, 400));
    const first = await buildTurnContext({ messages, budget });
    expect(first.rolled).toBe(true);

    messages.push(...turn('One more small task', 1, 100));
    const second = await buildTurnContext({ messages, budget, previous: first.checkpoint });

    expect(second.rolled).toBe(false);
    const prefix = JSON.stringify(toApiMessages(first.wire));
    expect(JSON.stringify(toApiMessages(second.wire.slice(0, first.wire.length)))).toBe(prefix);
    expect(second.wire.slice(first.wire.length)).toEqual(messages.slice(-4));
  });

  it('folds inside one long turn at step boundaries and keeps the request and what already ran', async () => {
    const budget = characterBudget(80_000);
    const messages = [system(), user('Migrate every module to the new API and never touch the tests folder.')];
    for (let index = 0; index < 400; index++) messages.push(...step(`module ${index} migrated `.padEnd(300, '.'), index % 2 ? 'edit_file' : 'read_file'));

    const result = await buildTurnContext({ messages, budget });

    expect(result.rolled).toBe(true);
    expect(result.fillAfter).toBeLessThanOrEqual(1);
    const block = String(result.wire[2].content);
    expect(result.checkpoint!.open!.id).toBe(messages[1].id);
    expect(result.checkpoint!.open!.receipts.length).toBeGreaterThan(0);
    expect(block).toContain('"tool":"edit_file"');
    // The request itself follows the checkpoint word for word, as the person's own message.
    expect(result.wire[3]).toBe(messages[1]);
    expect(result.wire[4].role).toBe('assistant');
    expectWellFormed(result.wire.slice(3));
  });

  it('carries a long turn across several folds without losing its request', async () => {
    const budget = characterBudget(80_000);
    const messages = [system(), user('Keep going until every file is migrated.')];
    let checkpoint;
    for (let round = 0; round < 6; round++) {
      for (let index = 0; index < 150; index++) messages.push(...step(`round ${round} step ${index} `.padEnd(300, '.')));
      const result = await buildTurnContext({ messages, budget, previous: checkpoint });
      expect(result.fillAfter).toBeLessThanOrEqual(1);
      expect(result.wire.filter(message => message.role === 'user')).toEqual([messages[1]]);
      expect(result.wire.indexOf(messages[1])).toBe(result.wire.findIndex(message => message.id === CONTEXT_CHECKPOINT_ID) + 1);
      checkpoint = result.checkpoint;
    }
    expect(checkpoint!.foldedTurns).toBe(0);
    expect(checkpoint!.open!.receipts.length + (checkpoint!.open!.olderReceipts ?? 0)).toBeGreaterThan(500);
  });

  it('shortens a single message larger than the whole budget and says where the rest is', async () => {
    const budget = characterBudget(50_000);
    const messages = [system(), user('Show me the log'), ...step('L'.repeat(400_000), 'read_log')];
    const stored: FlujoChatMessage[] = [];
    const result = await buildTurnContext({ messages, budget }, {
      storeWhole: async message => { stored.push(message); return 'flujo://run/c/whole-log'; },
    });
    expect(result.fillAfter).toBeLessThanOrEqual(1);
    expect(result.clippedIds).toEqual([messages.at(-1)!.id]);
    expect(stored).toHaveLength(1);
    expect(String(result.wire.at(-1)!.content)).toContain('flujo://run/c/whole-log');
    expectWellFormed(result.wire);
  });

  it('asks for one summary per fold, with input bounded by the budget, and folds without one when it fails', async () => {
    const budget = characterBudget(60_000);
    const messages = [system()];
    for (let index = 0; index < 60; index++) messages.push(...turn(`Task ${index}`, 4, 400));
    const inputs: number[] = [];
    const result = await buildTurnContext({ messages, budget }, {
      summarize: async ({ folded, previousSummary }) => { inputs.push(folded.length + previousSummary.length); return undefined; },
    });
    expect(result.rolled).toBe(true);
    expect(inputs.length).toBeGreaterThanOrEqual(1);
    expect(inputs.length).toBeLessThanOrEqual(4);
    for (const size of inputs) expect(size).toBeLessThanOrEqual(0.4 * 60_000);
    expect(result.checkpoint!.summary).toBe('');
    expect(result.fillAfter).toBeLessThanOrEqual(1);
  });

  it('puts the summary into the checkpoint and passes it to the next fold', async () => {
    const budget = characterBudget(60_000);
    const messages = [system()];
    for (let index = 0; index < 40; index++) messages.push(...turn(`Task ${index}`, 4, 400));
    const seen: string[] = [];
    const summarize = async ({ previousSummary }: { previousSummary: string }) => {
      seen.push(previousSummary);
      return `Summary after ${seen.length} folds.`;
    };
    const first = await buildTurnContext({ messages, budget }, { summarize });
    expect(first.checkpoint!.summary).toBe(`Summary after ${seen.length} folds.`);
    for (let index = 0; index < 40; index++) messages.push(...turn(`Later task ${index}`, 4, 400));
    const second = await buildTurnContext({ messages, budget, previous: first.checkpoint }, { summarize });
    expect(second.rolled).toBe(true);
    expect(seen).toContain(first.checkpoint!.summary);
    expect(String(second.wire[2].content)).toContain(second.checkpoint!.summary);
  });

  describe('a summary that failed', () => {
    const budget = characterBudget(60_000);
    const asked = (messages: readonly FlujoChatMessage[]) => messages.filter(message => message.role === 'user').map(message => message.id);
    const foldedRequests = (messages: readonly FlujoChatMessage[], checkpoint: ContextCheckpoint) =>
      asked(messages.slice(0, messages.findIndex(message => message.id === checkpoint.boundaryId) + 1));
    /** The turns one summary request was given, by the id each turn line quotes. */
    const offered = (folded: string) => [...folded.matchAll(/^Turn \d+ .*?\[(user-\d+)\]/gm)].map(match => match[1]);

    it('is made up for: the next fold offers its turns again, before the new ones', async () => {
      const messages = [system()];
      for (let index = 0; index < 40; index++) messages.push(...turn(`Task ${index}`, 4, 400));
      const first = await buildTurnContext({ messages, budget }, { summarize: async () => undefined });
      expect(first.checkpoint!.summary).toBe('');
      for (let index = 40; index < 80; index++) messages.push(...turn(`Task ${index}`, 4, 400));

      const requests: string[] = [];
      const second = await buildTurnContext({ messages, budget, previous: first.checkpoint }, {
        summarize: async ({ folded }) => { requests.push(folded); return 'Everything so far.'; },
      });

      expect(requests.flatMap(offered)).toEqual(foldedRequests(messages, second.checkpoint!));
      expect(second.checkpoint!.summary).toBe('Everything so far.');
    });

    it('is made up for in several requests when many folds went without one', async () => {
      const messages = [system()];
      let checkpoint: ContextCheckpoint | undefined;
      for (let round = 0; round < 8; round++) {
        for (let index = 0; index < 40; index++) messages.push(...turn(`Round ${round} task ${index}: ${'detail '.repeat(60)}`, 1, 100));
        checkpoint = (await buildTurnContext({ messages, budget, previous: checkpoint }, { summarize: async () => undefined })).checkpoint;
      }
      for (let index = 0; index < 40; index++) messages.push(...turn(`Last task ${index}`, 4, 400));

      const requests: Array<{ folded: string; previousSummary: string }> = [];
      const result = await buildTurnContext({ messages, budget, previous: checkpoint }, {
        summarize: async ({ folded, previousSummary }) => {
          requests.push({ folded, previousSummary });
          return `Summary ${requests.length}.`;
        },
      });

      expect(requests.length).toBeGreaterThan(2);
      for (const request of requests) expect(request.folded.length).toBeLessThanOrEqual(0.4 * 60_000);
      expect(requests.map(request => request.previousSummary)).toEqual(['', ...requests.slice(1).map((_, index) => `Summary ${index + 1}.`)]);
      expect(requests.flatMap(request => offered(request.folded))).toEqual(foldedRequests(messages, result.checkpoint!));
      expect(result.checkpoint!.summary).toBe(`Summary ${requests.length}.`);
    });

    it('is made up for inside one long turn, step by step', async () => {
      const messages = [system(), user('Keep going until every file is migrated.')];
      for (let index = 0; index < 150; index++) messages.push(...step(`step ${index} `.padEnd(300, '.')));
      const first = await buildTurnContext({ messages, budget }, { summarize: async () => undefined });
      expect(first.checkpoint!.open).toBeDefined();
      for (let index = 150; index < 300; index++) messages.push(...step(`step ${index} `.padEnd(300, '.')));

      const requests: string[] = [];
      const second = await buildTurnContext({ messages, budget, previous: first.checkpoint }, {
        summarize: async ({ folded }) => { requests.push(folded); return 'The first files are migrated.'; },
      });

      const boundary = messages.findIndex(message => message.id === second.checkpoint!.boundaryId);
      const calls = messages.slice(0, boundary + 1).flatMap(message => (message.role === 'tool' ? [message.tool_call_id] : []));
      expect([...requests.join('\n').matchAll(/"call_id":"([^"]+)"/g)].map(match => match[1])).toEqual(calls);
    });

    it.each([1, 2, 3])('and is being made up for loses no turn when request %i fails once', async failing => {
      const messages = [system()];
      let checkpoint: ContextCheckpoint | undefined;
      for (let round = 0; round < 8; round++) {
        for (let index = 0; index < 40; index++) messages.push(...turn(`Round ${round} task ${index}: ${'detail '.repeat(60)}`, 1, 100));
        checkpoint = (await buildTurnContext({ messages, budget, previous: checkpoint }, { summarize: async () => undefined })).checkpoint;
      }
      for (let index = 0; index < 40; index++) messages.push(...turn(`Last task ${index}`, 4, 400));

      let calls = 0;
      const summarizedTurns: string[] = [];
      const result = await buildTurnContext({ messages, budget, previous: checkpoint }, {
        summarize: async ({ folded }) => {
          if (++calls === failing) return undefined;
          summarizedTurns.push(...offered(folded));
          return 'Everything so far.';
        },
      });

      expect(summarizedTurns).toEqual(foldedRequests(messages, result.checkpoint!));
      expect(result.checkpoint!.summarizedThroughId).toBe(result.checkpoint!.boundaryId);
    });

    it('for one fold loses no turn when the next fold fails once too', async () => {
      const messages = [system()];
      for (let index = 0; index < 40; index++) messages.push(...turn(`Task ${index}`, 4, 400));
      const first = await buildTurnContext({ messages, budget }, { summarize: async () => undefined });
      for (let index = 40; index < 80; index++) messages.push(...turn(`Task ${index}`, 4, 400));

      let calls = 0;
      const summarizedTurns: string[] = [];
      const second = await buildTurnContext({ messages, budget, previous: first.checkpoint }, {
        summarize: async ({ folded }) => {
          if (++calls === 1) return undefined;
          summarizedTurns.push(...offered(folded));
          return 'Everything so far.';
        },
      });

      expect(summarizedTurns).toEqual(foldedRequests(messages, second.checkpoint!));
    });

    it('goes on without only the part that the model refuses again, and stays behind while nothing works', async () => {
      const messages = [system()];
      let checkpoint: ContextCheckpoint | undefined;
      for (let round = 0; round < 8; round++) {
        for (let index = 0; index < 40; index++) {
          messages.push(...turn(`Round ${round} task ${index}: ${round === 4 && index === 0 ? 'POISON' : 'detail '.repeat(60)}`, 1, 100));
        }
        checkpoint = (await buildTurnContext({ messages, budget, previous: checkpoint }, { summarize: async () => undefined })).checkpoint;
      }
      expect(checkpoint!.foldedTurns).toBeGreaterThan(0);
      expect(checkpoint!.summarizedThroughId).toBeUndefined();
      for (let index = 0; index < 40; index++) messages.push(...turn(`Last task ${index}`, 4, 400));

      const requests: string[] = [];
      const summarizedTurns: string[] = [];
      const result = await buildTurnContext({ messages, budget, previous: checkpoint }, {
        summarize: async ({ folded }) => {
          requests.push(folded);
          if (folded.includes('POISON')) return undefined;
          summarizedTurns.push(...offered(folded));
          return 'Everything else.';
        },
      });

      const expected = foldedRequests(messages, result.checkpoint!);
      const refused = requests.filter(folded => folded.includes('POISON')).at(-1)!;
      expect(summarizedTurns).toEqual(expected.filter(turnId => !offered(refused).includes(turnId)));
      expect(refused.length).toBeLessThanOrEqual(0.2 * 60_000 + 1_000);
      expect(result.checkpoint!.summarizedThroughId).toBe(result.checkpoint!.boundaryId);
    });

    it('does not hold up the summary for good when it is the old turns the model refuses', async () => {
      const messages = [system(), ...turn('POISON', 1, 100)];
      for (let index = 0; index < 40; index++) messages.push(...turn(`Task ${index}`, 4, 400));
      const summarize = async ({ folded }: { folded: string }) => (folded.includes('POISON') ? undefined : `Up to ${offered(folded).at(-1)}.`);
      const first = await buildTurnContext({ messages, budget }, { summarize });
      expect(first.checkpoint!.summary).toBe('');
      for (let index = 40; index < 80; index++) messages.push(...turn(`Task ${index}`, 4, 400));

      const second = await buildTurnContext({ messages, budget, previous: first.checkpoint }, { summarize });

      expect(second.checkpoint!.summary).toBe(`Up to ${foldedRequests(messages, second.checkpoint!).at(-1)}.`);
    });

    it('in a checkpoint of an older version is made up for, while a summary it does hold is never written again', async () => {
      const messages = [system()];
      for (let index = 0; index < 40; index++) messages.push(...turn(`Task ${index}`, 4, 400));
      const { checkpoint } = await buildTurnContext({ messages, budget });
      const { summarizedThroughId: _notKnownThen, ...saved } = checkpoint!;
      for (let index = 40; index < 80; index++) messages.push(...turn(`Task ${index}`, 4, 400));
      const firstOffered = async (previous: ContextCheckpoint) => {
        const requests: string[] = [];
        await buildTurnContext({ messages, budget, previous }, { summarize: async ({ folded }) => { requests.push(folded); return 'Summary.'; } });
        return offered(requests[0])[0];
      };

      expect(await firstOffered(saved)).toBe(asked(messages)[0]);
      expect(await firstOffered({ ...saved, summary: 'What an older version wrote.' })).toBe(asked(messages)[saved.foldedTurns]);
    });
  });

  describe('a summary written ahead', () => {
    const budget = characterBudget(60_000);
    const cost = { calls: 1, latencyMs: 10 };
    const ahead = { summarize: async () => 'Written ahead.' };
    const refuse = jest.fn(async () => 'Written while the person waited.');
    /** Adds turns until the request is at `fill` of the budget. */
    const growTo = async (messages: FlujoChatMessage[], fill: number, previous?: ContextCheckpoint) => {
      while ((await buildTurnContext({ messages, budget, previous, rollAtFill: 1 })).fillBefore < fill) {
        messages.push(...turn(`Task ${messages.length}`, 2, 300));
      }
    };
    const prepare = async (messages: FlujoChatMessage[], previous?: ContextCheckpoint, existing?: PreparedFold) => {
      const prepared = await prepareFold({ messages, budget, previous }, existing, ahead);
      return prepared && { ...prepared, cost };
    };

    beforeEach(() => refuse.mockClear());

    it('is used by the request that folds, which then asks for none', async () => {
      const messages = [system()];
      let previous: ContextCheckpoint | undefined;
      for (let round = 0; round < 3; round++) {
        await growTo(messages, 0.55, previous);
        expect(await prepare(messages, previous)).toBeUndefined();
        await growTo(messages, 0.62, previous);
        const prepared = await prepare(messages, previous);
        expect(prepared).toBeDefined();
        expect(await prepare(messages, previous, prepared)).toBeUndefined();

        const between = await buildTurnContext({ messages, budget, previous }, { summarize: refuse, prepared: async () => prepared });
        expect(between.rolled).toBe(false);
        await growTo(messages, 0.76, previous);
        const result = await buildTurnContext({ messages, budget, previous }, { summarize: refuse, prepared: async () => prepared });

        expect(result.adopted).toBe(prepared);
        expect(result.checkpoint).toMatchObject({ boundaryId: prepared!.boundaryId, summary: 'Written ahead.', summarizedThroughId: prepared!.boundaryId });
        expect(result.fillAfter).toBeLessThan(0.62);
        expect(wireFill(budget, result.wire)).toBeLessThanOrEqual(1);
        expectWellFormed(result.wire);
        previous = result.checkpoint;
      }
      expect(refuse).not.toHaveBeenCalled();
    });

    it('is written inside a long turn too, and folds at a finished step', async () => {
      const messages = [system(), user('Keep going until every file is migrated.')];
      const grow = async (fill: number) => {
        while (wireFill(budget, messages) < fill) messages.push(...step(`step ${messages.length} `.padEnd(300, '.')));
      };
      await grow(0.65);
      const prepared = await prepare([...messages, step('')[0]]);
      await grow(0.8);
      const result = await buildTurnContext({ messages, budget }, { summarize: refuse, prepared: async () => prepared });
      expect(result.adopted).toBe(prepared);
      expect(result.checkpoint!.open!.id).toBe(messages[1].id);
      expect(result.wire.filter(message => message.role === 'user')).toEqual([messages[1]]);
      expectWellFormed(result.wire);
      expect(refuse).not.toHaveBeenCalled();
    });

    it('is dropped when a message it covers changed, or the checkpoint it goes on from did', async () => {
      const messages = [system()];
      await growTo(messages, 0.62);
      const prepared = await prepare(messages);
      await growTo(messages, 0.76);
      const adopts = async (history: FlujoChatMessage[], previous?: ContextCheckpoint) =>
        (await buildTurnContext({ messages: history, budget, previous }, { summarize: refuse, prepared: async () => prepared })).adopted;

      expect(await adopts(messages)).toBe(prepared);
      expect(refuse).not.toHaveBeenCalled();

      const edited = messages.map((message, index) => (index === 1 ? { ...message, content: 'Something else' } as FlujoChatMessage : message));
      expect(await adopts(edited)).toBeUndefined();
      expect(refuse).toHaveBeenCalled();
      expect(await prepare(edited, undefined, prepared)).toBeDefined();

      const { checkpoint } = await buildTurnContext({ messages, budget }, ahead);
      await growTo(messages, 0.76, checkpoint);
      expect(await adopts(messages, checkpoint)).toBeUndefined();
      expect(await adopts(messages.slice(0, messages.findIndex(message => message.id === prepared!.boundaryId) + 1).concat(turn('Went back', 60, 600)))).toBe(prepared);
      expect(await adopts(messages.slice(0, 3).concat(turn('Went back further', 60, 600)))).toBeUndefined();
    });

    it('holds what it covers when only part of it could be written, and the next one goes on from there', async () => {
      const messages = [system()];
      let previous: ContextCheckpoint | undefined;
      for (let round = 0; round < 8; round++) {
        for (let index = 0; index < 40; index++) messages.push(...turn(`Round ${round} task ${index}: ${'detail '.repeat(60)}`, 1, 100));
        previous = (await buildTurnContext({ messages, budget, previous }, { summarize: async () => undefined })).checkpoint;
      }
      await growTo(messages, 0.65, previous);
      let calls = 0;
      const partly = await prepareFold({ messages, budget, previous }, undefined, { summarize: async () => (++calls === 1 ? 'The oldest turns.' : undefined) });
      expect(partly!.summary).toBe('The oldest turns.');
      expect(partly!.summarizedThroughId).not.toBe(partly!.boundaryId);

      await growTo(messages, 0.76, previous);
      const result = await buildTurnContext({ messages, budget, previous }, { summarize: refuse, prepared: async () => ({ ...partly!, cost }) });
      expect(refuse).not.toHaveBeenCalled();
      expect(result.checkpoint!.summarizedThroughId).toBe(partly!.summarizedThroughId);
      expect(String(result.wire[2].content)).toContain(`(It ends at [${partly!.summarizedThroughId}]`);
    });

    it('is tried once per fold when it fails, and the request that folds writes its own', async () => {
      const messages = [system()];
      await growTo(messages, 0.62);
      const failed = await prepareFold({ messages, budget }, undefined, { summarize: async () => undefined });
      expect(failed!.summary).toBe('');
      await growTo(messages, 0.7);
      expect(await prepare(messages, undefined, { ...failed!, cost })).toBeUndefined();
      await growTo(messages, 0.76);
      const result = await buildTurnContext({ messages, budget }, { summarize: refuse, prepared: async () => ({ ...failed!, cost }) });
      expect(result.adopted).toBeUndefined();
      expect(result.checkpoint!.summary).toBe('Written while the person waited.');
    });

    it('is not used when the person asks to fold everything now', async () => {
      const messages = [system()];
      await growTo(messages, 0.62);
      const prepared = await prepare(messages);
      const result = await buildTurnContext({ messages, budget, force: true }, { summarize: refuse, prepared: async () => prepared });
      expect(result.adopted).toBeUndefined();
      expect(result.checkpoint!.boundaryId).not.toBe(prepared!.boundaryId);
    });
  });

  it('folds on request even when the history is small', async () => {
    const messages = [system(), ...turn('First task', 2, 100), ...turn('Second task', 2, 100), user('Now summarize what we did')];
    const result = await buildTurnContext({ messages, budget: characterBudget(1_000_000), force: true });
    expect(result.rolled).toBe(true);
    expect(result.wire.at(-1)).toBe(messages.at(-1));
    expect(result.wire.filter(message => message.role === 'tool')).toHaveLength(0);
  });

  it('quotes standing rules from the person in the checkpoint', async () => {
    const budget = characterBudget(60_000);
    const messages = [system(), ...turn('Never push to main without a pull request.', 1, 100)];
    for (let index = 0; index < 40; index++) messages.push(...turn(`Task ${index}`, 4, 400));
    const result = await buildTurnContext({ messages, budget });
    expect(result.checkpoint!.rules.map(rule => rule.text)).toContain('Never push to main without a pull request.');
    expect(String(result.wire[2].content)).toContain('## Standing rules from the user');
  });

  it('still sends the first prohibition after many later standing rules', async () => {
    const budget = characterBudget(60_000);
    const first = 'Never push to main without a pull request.';
    const messages = [system(), ...turn(first, 1, 100)];
    let checkpoint: ContextCheckpoint | undefined;
    let wire: FlujoChatMessage[] = [];
    for (let round = 0; round < 3; round++) {
      for (let index = 0; index < 20; index++) {
        const rule = `Task ${round}.${index}: only change module ${index}, do not touch module ${index + 1} and always run the tests.`;
        messages.push(...turn(rule.padEnd(300, '.'), 2, 300));
      }
      const result = await buildTurnContext({ messages, budget, previous: checkpoint });
      expect(result.fillAfter).toBeLessThanOrEqual(1);
      checkpoint = result.checkpoint;
      wire = result.wire;
    }
    expect(wire.some(message => message.content === first)).toBe(false);
    const block = String(wire.find(message => message.id === CONTEXT_CHECKPOINT_ID)?.content);
    expect(messages.filter(message => message.role === 'user').length).toBeGreaterThan(50);
    expect(checkpoint!.foldedTurns).toBeGreaterThan(30);
    expect(block).toContain(first);
    const newestFolded = checkpoint!.rules.at(-1)!;
    expect(block).toContain(newestFolded.id);
  });

  it('drops a saved checkpoint whose boundary left the conversation and rebuilds it', async () => {
    const budget = characterBudget(60_000);
    const messages = [system()];
    for (let index = 0; index < 40; index++) messages.push(...turn(`Task ${index}`, 4, 400));
    const first = await buildTurnContext({ messages, budget });
    const saved = { 'node:full-history': first.checkpoint! };
    expect(validateContextCheckpoints(saved, messages)).toEqual(saved);
    const restored = messages.slice(0, 5);
    expect(validateContextCheckpoints(saved, restored)).toBeUndefined();
    const rebuilt = await buildTurnContext({ messages: restored, budget, previous: first.checkpoint });
    expect(rebuilt.wire).toBe(restored);
  });
});

it('puts a text in one line whatever its words stand apart by', () => {
  const pieces = [' ', '\n', '\t', '\r\n', '\u00a0', '\u2028', 'word'];
  let texts = [''];
  for (let length = 0; length < 5; length++) texts = texts.flatMap(text => pieces.map(piece => text + piece));
  expect(texts.filter(text => oneLine(text) !== text.split(/\s+/).filter(Boolean).join(' '))).toEqual([]);
});

describe('conversation archive', () => {
  const store = () => {
    const nodes = new Map<string, ArchiveEntry[] | { children: ArchiveNode[] }>();
    const persist: PersistArchiveNode = async (payload, sourceMessageCount) => {
      const text = JSON.stringify(payload);
      expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(MAX_LEAF_BYTES);
      if (!Array.isArray(payload)) expect(payload.children.length).toBeLessThanOrEqual(MAX_CHILDREN);
      const uri = `flujo://run/c/${nodes.size}`;
      nodes.set(uri, JSON.parse(text));
      return { resourceUri: uri, sourceMessageCount };
    };
    const walk = (uri: string, depth = 0): { entries: ArchiveEntry[]; depth: number } => {
      const node = nodes.get(uri)!;
      if (Array.isArray(node)) return { entries: node, depth };
      const parts = node.children.map(child => walk(child.resourceUri, depth + 1));
      return { entries: parts.flatMap(part => part.entries), depth: Math.max(...parts.map(part => part.depth)) };
    };
    return { persist, walk, nodes };
  };

  it('splits a message larger than one stored file into searchable parts', async () => {
    const { persist, walk } = store();
    const huge: FlujoChatMessage = { id: 'huge', role: 'tool', tool_call_id: 'call', content: 'needle '.repeat(2_000_000), timestamp: 1 };
    const root = await writeArchiveTree([huge], persist);
    const { entries } = walk(root!.resourceUri);
    expect(entries.length).toBeGreaterThan(1);
    expect(entries.every(entry => entry.id === 'huge')).toBe(true);
    expect(entries.map(entry => entry.content).join('')).toBe(huge.content);
  });

  it('catches up on folded messages a failed archive write missed', async () => {
    const { persist, walk } = store();
    let failing = false;
    const archive: TurnContextDeps['archive'] = async (messages, ranges) => {
      if (failing) return undefined;
      const stored = await appendToArchive(ranges, messages, persist);
      return stored.root && { uri: stored.root.resourceUri, ranges: stored.ranges };
    };
    const budget = characterBudget(60_000);
    const messages = [system()];
    let checkpoint: ContextCheckpoint | undefined;
    for (const fails of [false, true, false, true, true, false]) {
      for (let index = 0; index < 30; index++) messages.push(...turn(`Task ${messages.length}`, 4, 400));
      failing = fails;
      const result = await buildTurnContext({ messages, budget, previous: checkpoint }, { archive });
      expect(result.rolled).toBe(true);
      checkpoint = result.checkpoint;
      const block = String(result.wire.find(message => message.id === CONTEXT_CHECKPOINT_ID)?.content);
      expect(block.includes('Every one of them is in')).toBe(!fails);
    }
    const boundary = messages.findIndex(message => message.id === checkpoint!.boundaryId);
    const { entries } = walk(checkpoint!.archiveUri!);
    expect(entries.map(entry => entry.id)).toEqual(messages.slice(1, boundary + 1).map(message => message.id));
  });

  it('adds every fold without rewriting earlier ones and stays shallow after thousands of folds', async () => {
    const { persist, walk } = store();
    let ranges: Awaited<ReturnType<typeof appendToArchive>>['ranges'] = [];
    let root: ArchiveNode | undefined;
    for (let fold = 0; fold < 2_000; fold++) {
      const appended = await appendToArchive(ranges, [{ id: `m${fold}`, role: 'user', content: `fold ${fold}`, timestamp: fold }], persist);
      ranges = appended.ranges;
      root = appended.root;
    }
    expect(ranges.length).toBeLessThan(MAX_CHILDREN * 3);
    const { entries, depth } = walk(root!.resourceUri);
    expect(entries.map(entry => entry.id)).toEqual(Array.from({ length: 2_000 }, (_, fold) => `m${fold}`));
    expect(depth).toBeLessThanOrEqual(4);
  });
});
