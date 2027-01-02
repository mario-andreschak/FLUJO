import { A2A_UNREACHABLE_STATUS } from '@/shared/a2aModels';
import { FLEET_UNREACHABLE_STATUS } from '@/shared/fleetModels';
import { APP_AWAY_WAIT_STATUS, APP_UPDATE_WAIT_STATUS } from '@/shared/types/mcp/appWait';
import { chatRunAfter, waitsForItsTurn } from '@/shared/chatRun';
import type { ChatRun } from '@/shared/types/chatPage';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { ANTIGRAVITY_RESTART_STATUS } from '@/shared/types/model/antigravityProblems';
import { ANTIGRAVITY_RUN_WAIT_STATUS } from '@/shared/types/model/antigravitySignIn';

type Facts<Event = ExecutionEvent> = Event extends ExecutionEvent ? Omit<Event, 'conversationId' | 'seq' | 'timestamp'> : never;

const after = (...events: Facts[]) => events.reduce<ChatRun | undefined>(
  (run, event, at) => chatRunAfter(run, { conversationId: 'chat', seq: at, timestamp: at, ...event } as ExecutionEvent), undefined,
);
const begun = { type: 'run:start' } as Facts;
const status = (facts: object) => ({ type: 'model:status', ...facts }) as Facts;

describe('what a chat works on', () => {
  it.each([
    [{ kind: 'status', state: 'compacting' }, 'room'],
    [{ kind: 'api_retry', state: 'retrying' }, 'claude'],
    [{ kind: 'rate_limit_event', state: 'rejected' }, 'claude-limit'],
    [{ kind: ANTIGRAVITY_RUN_WAIT_STATUS, state: 'waiting' }, 'antigravity'],
    [{ kind: ANTIGRAVITY_RESTART_STATUS, state: 'restarting' }, 'antigravity-restart'],
    [{ kind: A2A_UNREACHABLE_STATUS, state: 'waiting' }, 'agent'],
    [{ kind: FLEET_UNREACHABLE_STATUS, state: 'waiting' }, 'machine'],
  ])('knows what keeps the AI from going on: %o', (facts, waitsFor) => {
    expect(after(begun, status(facts))).toMatchObject({ waitsFor });
  });

  it('notes when something came last, but not for every word, and not that a command still runs', () => {
    const at = (timestamp: number, facts: object) => ({ timestamp, ...facts }) as unknown as Facts;
    const heard = (...events: Facts[]) => after(begun, ...events)?.heardAt;
    const word = { type: 'model:delta' };
    expect(heard(at(9_000, word))).toBeUndefined();
    expect(heard(at(11_000, word), at(20_000, word))).toBe(11_000);
    expect(heard(at(11_000, word), at(21_000, { ...word, depth: 1 }))).toBe(21_000);
    expect(heard(at(11_000, word), at(40_000, { type: 'tool:progress', toolCallId: 'a', message: '[command still running: 30s]' }))).toBe(11_000);
  });

  it('names the app that is being updated, until it is ready', () => {
    const wait = (state: string) => status({ kind: APP_UPDATE_WAIT_STATUS, state, app: 'Notes' });
    expect(after(begun, wait('waiting'))).toMatchObject({ waitsFor: 'app', app: 'Notes' });
    expect(after(begun, wait('waiting'), wait('over'))).toEqual({ id: 'run-0', startedAt: 0, steps: [] });
  });

  it('says that a machine is away until something comes from it, also while it is asked again', () => {
    const waits = [begun, status({ kind: FLEET_UNREACHABLE_STATUS, state: 'waiting', app: 'Laptop' }), { type: 'model:dispatch' } as Facts, { type: 'model:dispatch-result' } as Facts];
    expect(after(...waits)).toMatchObject({ waitsFor: 'machine', app: 'Laptop' });
    expect(after(...waits, { type: 'model:delta' } as Facts)).toEqual({ id: 'run-0', startedAt: 0, steps: [] });
  });

  it('names the computer it waits for while the app on it cannot be reached', () => {
    expect(after(begun, status({ kind: APP_AWAY_WAIT_STATUS, state: 'waiting', app: 'Laptop' }))).toMatchObject({ waitsFor: 'machine-soon', app: 'Laptop' });
  });

  it('forgets a wait with the next thing that happens, but not when only the cost is told', () => {
    const waits = [begun, status({ kind: 'api_retry', state: 'retrying' })];
    expect(after(...waits, status({ kind: 'accounting' }))).toHaveProperty('waitsFor', 'claude');
    expect(after(...waits, status({ kind: 'status', state: 'working' }))).not.toHaveProperty('waitsFor');
  });

  it('knows that an automation holds the chat back until a run begins or nobody waits any more', () => {
    const held = { type: 'run:held' } as Facts;
    expect(after(held, status({ kind: 'status', state: 'working' }))).toMatchObject({ waitsFor: 'automation', steps: [] });
    expect(after(held, begun)).toEqual({ id: 'run-1', startedAt: 1, steps: [] });
    expect(after(held, { type: 'run:held', over: true } as Facts)).toBeUndefined();
    expect(after(begun, held, { type: 'run:held', over: true } as Facts)).toEqual({ id: 'run-0', startedAt: 0, steps: [] });
  });

  it.each(['place', 'memory'] as const)('knows that a chat waits for %s, and that its work begins again', waitsFor => {
    const held = { type: 'run:held', waitsFor } as Facts;
    expect(after({ type: 'run:begins', id: 'one' } as Facts, held)).toMatchObject({ id: 'begins-one', waitsFor });
    expect(after({ type: 'run:begins', id: 'one' } as Facts, held, { type: 'run:held', over: true } as Facts)).not.toHaveProperty('waitsFor');
  });

  it('knows that an agent with memory is busy elsewhere, and clears that when its work begins or is taken back', () => {
    const held = { type: 'run:held', waitsFor: 'busy', agent: 'Jim' } as Facts;
    expect(after(held, status({ kind: 'status', state: 'working' }))).toMatchObject({ id: 'held-0', waitsFor: 'busy', agent: 'Jim', steps: [] });
    expect(waitsForItsTurn(after(held))).toBe(true);
    expect(after(held, { type: 'run:held', over: true } as Facts)).toBeUndefined();
    expect(after(held, begun)).toEqual({ id: 'run-1', startedAt: 1, steps: [] });
    expect(after({ type: 'run:begins', id: 'one' } as Facts, held)).toMatchObject({ id: 'begins-one', waitsFor: 'busy', agent: 'Jim' });
    expect(after({ type: 'run:begins', id: 'one' } as Facts, held, { type: 'run:held', over: true } as Facts)).toEqual({ id: 'begins-one', startedAt: 0, steps: [] });
  });

  it('knows of somebody who works along that their AI does not answer, until they write again', () => {
    const lane = { depth: 1, laneRun: 'turn', laneIndex: 0, laneCount: 1, laneTitle: 'Ana', laneConversationId: 'chat-of-ana' };
    const waits = [begun, { type: 'subflow:start', ...lane }, { type: 'recovery:retry', retryAt: 99, ...lane }] as Facts[];
    expect(after(...waits)?.steps).toMatchObject([{ helperName: 'Ana', retryAt: 99 }]);
    expect(after(...waits)?.retryAt).toBeUndefined();
    const writes = { type: 'tool:progress', toolCallId: 'turn:0', name: 'subflow', progress: 0, message: 'I think' } as Facts;
    expect(after(...waits, writes)?.steps[0]).toMatchObject({ said: 'I think', retryAt: undefined });
    expect(after(begun, waits[2])?.steps).toEqual([]);
  });

  it('knows that work step by step stands until the person lets it go on', () => {
    const paused = { type: 'run:paused', reason: 'debug', held: { does: 'begins', step: 'Check' } } as Facts;
    expect(after(begun, paused, { type: 'recovery:transition' } as Facts)).toEqual({
      id: 'run-0', startedAt: 0, steps: [], waitsFor: 'test', held: { does: 'begins', step: 'Check' },
    });
    expect(after(begun, paused, begun)).toEqual({ id: 'run-2', startedAt: 2, steps: [] });
  });

  it('keeps the last line a tool wrote while it works', () => {
    const call = { type: 'tool:call', toolCallId: 'a', name: 'bash__run', args: '{}' } as Facts;
    const says = (message: string) => ({ type: 'tool:progress', toolCallId: 'a', name: 'bash__run', progress: 1, message }) as Facts;
    expect(after(begun, call, says('one'), says('two\nthree\n'))?.steps).toMatchObject([{ id: 'a', state: 'working', said: 'three' }]);
    expect(after(begun, call, says('one'), says(' '))?.steps).toMatchObject([{ said: 'one' }]);
    expect(after(begun, call, says('one'), says('[command still running: 10s]'))?.steps).toMatchObject([{ said: 'one' }]);
    expect(after(begun, says('one'))?.steps).toEqual([]);
  });

  it('keeps the newest of what a tool wrote, as a window for commands shows it, until it is done', () => {
    const call = { type: 'tool:call', toolCallId: 'a', name: 'bash__run', args: '{}' } as Facts;
    const says = (message: string) => ({ type: 'tool:progress', toolCallId: 'a', name: 'bash__run', progress: 1, message }) as Facts;
    const stepAfter = (...messages: string[]) => after(begun, call, ...messages.map(says))?.steps[0];
    const wrote = (...messages: string[]) => stepAfter(...messages)?.output;
    expect(wrote('one\n', 'tw', 'o\r\nthree\n')).toBe('one\ntwo\nthree\n');
    expect(wrote('Step 1', '[command still running: 10s]', 'Step 2')).toBe('Step 1\nStep 2');
    expect(wrote('10%\r', '55%\r', '90%\r100%\n', 'ready\n')).toBe('100%\nready\n');
    for (const pieces of [['10 %\r20 %\r30 %'], ['10 %\r', '20 %\r', '30 %'], ['10 %', '\r20 %', '\r30 %']]) {
      expect(stepAfter(...pieces)).toMatchObject({ said: '30 %', output: '30 %' });
    }
    expect(stepAfter('one\r\ntwo\r\n')).toMatchObject({ said: 'two', output: 'one\ntwo\n' });
    const long = wrote(...Array.from({ length: 3_000 }, (_, at) => `line ${at}\n`))!;
    expect(long.length).toBeLessThan(10_000);
    expect(long.endsWith('line 2998\nline 2999\n')).toBe(true);
    expect(after(begun, call, says('one\n'), { type: 'tool:result', toolCallId: 'a', name: 'bash__run' } as Facts)?.steps[0].output).toBeUndefined();
  });

  it('keeps little of a tool that writes one line without an end, or writes over its line again and again', () => {
    const call = { type: 'tool:call', toolCallId: 'a', name: 'bash__run', args: '{}' } as Facts;
    const stepAfter = (message: string) =>
      after(begun, call, { type: 'tool:progress', toolCallId: 'a', name: 'bash__run', progress: 1, message } as Facts)!.steps[0];
    const packed = stepAfter(`${'x'.repeat(5_000_000)}end`);
    expect(packed.output).toBe(`${'x'.repeat(7_997)}end`);
    expect(packed.said).toBe('x'.repeat(200));
    const counted = stepAfter(Array.from({ length: 200_001 }, (_, at) => `${at} done`).join('\r'));
    expect(counted).toMatchObject({ said: '200000 done', output: '200000 done' });
  });
});
