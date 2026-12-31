import { automationState, runState } from '@/frontend/components/automations/page/automationState';
import { agentPlace } from '@/frontend/components/AgentWithMemory/agentPlace';
import { rightAfter } from '@/shared/types/plannedExecution';
import { endedWords, sayEnded } from '@/frontend/utils/waitingWords';
import type { EndReason } from '@/shared/types/chatPage';
import { entry, minutesAgo, names, NOW, run, wordsIn } from './automations';

const english = wordsIn('en');
const stateOf = (...args: Parameters<typeof entry>) => automationState(entry(...args), NOW, english, names);

describe('what the list says about an automation', () => {
  it('says the next start and how it went last time', () => {
    expect(stateOf('a', {}, { lastRun: run('1'), status: { nextRun: minutesAgo(-20 * 60) } })).toEqual({ text: expect.stringMatching(/^Next: tomorrow, /), last: 'Last: done, 3 hours ago' });
  });

  it('says which start is left out, and how long it is paused', () => {
    const monday = { type: 'schedule', cron: '0 9 * * *', timezone: 'UTC' } as const;
    const status = { armed: false, notArmedReason: 'paused-until' as never, nextRun: '2026-12-26T09:00:00.000Z' };
    expect(stateOf('a', { trigger: monday, pausedUntil: rightAfter('2026-12-25T09:00:00.000Z') }, { status })).toEqual({ text: expect.stringMatching(/^Next: Sat.* · tomorrow, .* left out$/) });
    expect(stateOf('a', { trigger: monday, pausedUntil: '2026-12-25T21:00:00.000Z' }, { status })).toEqual({
      state: 'paused', text: expect.stringMatching(/^Paused until tomorrow, /), next: expect.stringMatching(/^Next: Sat/),
    });
  });

  it('says the next start beside a failure', () => {
    const lastRun = run('1', { status: 'error', finishedAt: minutesAgo(7 * 24 * 60) });
    expect(stateOf('a', {}, { lastRun, status: { nextRun: minutesAgo(-20 * 60) } })).toMatchObject({ text: 'Failed 7 days ago', next: expect.stringMatching(/^Next: tomorrow, /) });
  });

  it.each([
    { message: 'x', httpStatus: 402, provider: 'openai', errorClass: 'provider' },
    { message: 'x', errorClass: 'authentication' },
    { message: 'x', errorClass: 'context_limit' },
    { message: 'x' },
  ] as EndReason[])('says about a failure what the chat says: %j', error => {
    const ended = endedWords({ lastError: error, source: 'automation' }, english)!;
    const shown = stateOf('a', {}, { lastRun: run('1', { status: 'error', reason: { kind: 'ended', error } }) });
    expect(shown.detail).toBe([sayEnded(ended), ended.help].filter(Boolean).join(' · '));
    expect(shown.canTryAgain ?? false).toBe(ended.isHelpToTryAgain);
  });

  it('offers another AI where the automation has its AI', () => {
    const lastRun = run('1', { status: 'error', reason: { kind: 'ended', error: { message: 'x', httpStatus: 402, provider: 'openai' } as EndReason } });
    const hrefOf = (more: Parameters<typeof entry>[1]) => stateOf('a', more, { lastRun }).fix;
    expect(hrefOf({})).toMatchObject({ label: 'Use another AI', href: '/flows?flow=research' });
    expect(agentPlace(new URL(hrefOf({ personaId: 'jim' })!.href!, 'http://flujo').searchParams)).toEqual({ tab: 'setup' });
    expect(hrefOf({ modelId: 'm1' })?.href).toBeUndefined();
  });

  it('asks the person as long as one of its runs does, whatever happened to later starts', () => {
    const now = [{ runId: '1', since: minutesAgo(60), conversationId: 'c1', asks: true as const }];
    const lastRun = run('2', { status: 'skipped', reason: { kind: 'waits-for-answer' } });
    expect(stateOf('a', {}, { now, lastRun, status: { waitingStarts: 3 } })).toMatchObject({
      state: 'needs-you', detail: 'It asks before it goes on · 3 starts are waiting', fix: { href: '/chat?conversation=c1' },
    });
    expect(stateOf('a', { enabled: false }, { now, lastRun }).text).toBe('Switched off');
  });

  it('says what it waits for when no time starts it', () => {
    expect(stateOf('a', { trigger: { type: 'file-watch', path: '/in', events: ['add'] } }).text).toBe('Waiting for a file');
  });

  it('says how long it works and how many starts wait behind it', () => {
    expect(stateOf('a', {}, { status: { running: true, runningSince: minutesAgo(5), waitingStarts: 2 } })).toEqual({ state: 'working', text: 'Working', detail: 'Began 5 minutes ago · 2 starts are waiting' });
  });

  it('shows a failed run with its reason and the way to the solution, and what a program said apart from it', () => {
    const lastRun = run('1', { status: 'error', error: 'HTTP 401 invalid_grant', reason: { kind: 'ai-signed-out', modelId: 'm1' }, finishedAt: minutesAgo(20) });
    expect(stateOf('a', {}, { lastRun })).toEqual({
      state: 'failed', text: 'Failed 20 minutes ago', detail: 'The AI model does not accept the sign-in or the key', fix: { label: 'Open the AI model', href: '/models?edit=m1' }, technical: 'HTTP 401 invalid_grant',
    });
  });

  it.each(['step-without-agent', 'flow_invalid'])('leads to the agent when only a change of the agent helps: %s', (code) => {
    const error = { message: 'raw', code };
    const lastRun = run('1', { status: 'error', error: 'raw', reason: { kind: 'ended', error } });
    expect(stateOf('a', {}, { lastRun }).fix).toMatchObject({ label: 'Open the agent', href: '/flows?flow=research' });
  });

  it('says it cannot start when its app is signed out, but not when only one start was given up', () => {
    const status = { lastTriggerError: 'raw text' };
    expect(stateOf('a', {}, { status: { ...status, startProblem: { kind: 'app-signed-out', app: 'gmail' } } })).toMatchObject({ text: 'Gmail is signed out', technical: 'raw text' });
    expect(stateOf('a', {}, { lastRun: run('1'), status: { ...status, startProblem: { kind: 'keeps-failing', tries: 3 } } })).toMatchObject({ text: 'It failed 3 times. FLUJO keeps trying, with longer pauses', last: 'Last: done, 3 hours ago' });
  });

  it('says which app its agent lacks and where to choose another, also while it is switched off', () => {
    const appProblem = { kind: 'app-missing' as const, app: 'gmail', agentId: 'a1' };
    const fix = { label: 'Choose another app', href: '/flows?flow=a1' };
    expect(stateOf('a', { enabled: false }, { appProblem })).toEqual({ text: 'Switched off', detail: 'The app Gmail is missing', fix });
    expect(stateOf('a', {}, { appProblem, status: { nextRun: minutesAgo(-20 * 60) } })).toMatchObject({ state: 'failed', text: 'The app Gmail is missing', next: expect.stringMatching(/^Next: /), fix });
  });

  it('sends nobody to a healthy setting when a start failed for another reason', () => {
    const shown = stateOf('a', {}, { lastRun: run('1'), status: { lastTriggerError: 'ENOSPC', startProblem: { kind: 'tries-again' } } });
    expect(shown).toEqual({ state: 'failed', text: 'A start could not begin. FLUJO tries again by itself', last: 'Last: done, 3 hours ago', technical: 'ENOSPC' });
  });

  it('is calm about connecting again, about being switched off and about the pause', () => {
    expect(stateOf('a', {}, { status: { lastTriggerError: 'x', startProblem: { kind: 'reconnecting' } } })).toEqual({ text: 'Connecting again' });
    expect(stateOf('a', { enabled: false }, { status: { lastTriggerError: 'x' } })).toEqual({ text: 'Switched off' });
    expect(stateOf('a', {}, { status: { armed: false, notArmedReason: 'paused' } })).toMatchObject({ state: 'paused' });
  });

  it.each([
    ['paused', {}, { status: { armed: false, notArmedReason: 'paused' as const } }],
    ['switched off', { enabled: false }, {}],
    ['held back', {}, { status: { blockedByExclusive: true } }],
    ['working', {}, { status: { running: true } }],
    ['unable to start', {}, { status: { lastTriggerError: 'x' } }],
    ['failed', {}, { lastRun: run('1', { status: 'error' }) }],
    ['asking', {}, { lastRun: run('1', { status: 'needs_approval' }) }],
    ['without its agent', {}, { missing: { kind: 'agent' as const, id: 'x', name: 'Kim' } }],
  ])('says how many starts wait and since when while it is %s', (_name, more, facts: Parameters<typeof entry>[2] = {}) => {
    const { detail } = stateOf('a', more, { ...facts, status: { ...facts.status, waitingStarts: 7, oldestWaitingAt: minutesAgo(24 * 60) } });
    expect(detail).toMatch(/7 starts waiting since yesterday, /);
  });

  it('leads to the chat where it waits for an answer, and says so when nobody could answer', () => {
    const asked = { status: 'needs_approval' as const, conversationId: 'c1' };
    expect(stateOf('a', {}, { lastRun: run('1', asked) })).toMatchObject({ state: 'needs-you', fix: { label: 'Open the chat', href: '/chat?conversation=c1' } });
    expect(stateOf('a', { enabled: false }, { lastRun: run('1', asked) }).last).toBe('Last: waits for your answer, 3 hours ago');
    const ended = stateOf('a', {}, { lastRun: run('1', { ...asked, reason: { kind: 'had-to-ask' } }) });
    expect(ended).toMatchObject({ state: 'failed', text: 'Failed 3 hours ago', detail: expect.stringMatching(/nobody can answer/) });
    expect(ended.fix).toBeUndefined();
  });

  it('names the automation it waits for', () => {
    const waits = { waitsForExclusive: true, blockedByExclusive: true, waitingStarts: 1 };
    expect(stateOf('a', {}, { status: { ...waits, exclusiveHolderName: 'Cleaning' } })).toEqual({ text: 'Waits until “Cleaning” is done', detail: '1 start is waiting' });
    expect(stateOf('a', { enabled: false }, { status: waits }).text).toBe('Waits until another automation is done');
  });

  it('says that its person may not run it any more, before how it went last time', () => {
    const waits = (mayNotRun: object) => stateOf('a', {}, { lastRun: run('1', { status: 'skipped' }), mayNotRun: mayNotRun as never });
    expect(waits({ who: 'starter', name: 'Hans' })).toEqual({ state: 'paused', text: 'Waits', detail: 'Hans, who set it up, can no longer run things here' });
    expect(waits({ who: 'starter' }).detail).toBe('Whoever set it up can no longer run things here');
    expect(waits({ who: 'owner', name: 'Hans' }).detail).toBe('This workspace belongs to Hans, whose account is turned off');
    expect(waits({ who: 'owner' }).detail).toBe('Everybody who may run things here is turned off');
  });

  it('asks for another agent when its agent was deleted', () => {
    const lastRun = run('1', { status: 'error', reason: { kind: 'agent-gone' } });
    expect(stateOf('a', {}, { missing: { kind: 'agent', id: 'x', name: 'Kim' }, lastRun })).toMatchObject({ state: 'failed', fix: { label: 'Choose another agent' } });
    expect(stateOf('a', {}, { lastRun })).not.toHaveProperty('state');
  });

  it('asks for another AI only while nobody answers instead of the deleted one', () => {
    const missing = { kind: 'ai' as const, id: 'x', name: 'Sam' };
    expect(stateOf('a', {}, { missing })).toMatchObject({ state: 'failed', text: 'Its AI was deleted', fix: { label: 'Choose another AI' } });
    expect(stateOf('a', {}, { missing: { ...missing, goesOnWith: { kind: 'ai', name: 'Kim' } } })).not.toHaveProperty('state');
  });
});

it('says how each run ended', () => {
  const end = (more: Parameters<typeof run>[1]) => runState(run('1', more), english, names);
  expect(end({})).toMatchObject({ state: 'done' });
  expect(end({ status: 'capped', cappedReason: 'runLimit' }).detail).toBeTruthy();
  expect(end({ status: 'capped', cappedReason: 'runLimit' }).detail).not.toBe(end({ status: 'capped', cappedReason: 'maxTurns' }).detail);
  expect(end({ status: 'error', interrupted: true, error: 'raw' })).not.toHaveProperty('technical');
  expect(end({ status: 'skipped', reason: { kind: 'still-running' } })).toMatchObject({ detail: 'The run before was still going' });
  expect(end({ status: 'needs_approval' })).toMatchObject({ state: 'needs-you' });
});
