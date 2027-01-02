import type { ChatRun, StepLine } from './types/chatPage';
import type { ExecutionEvent, ModelStatusEvent } from './types/execution/events';
import { A2A_UNREACHABLE_STATUS } from './a2aModels';
import { FLEET_UNREACHABLE_STATUS } from './fleetModels';
import { APP_AWAY_WAIT_STATUS, APP_UPDATE_WAIT_STATUS } from './types/mcp/appWait';
import { ANTIGRAVITY_RESTART_STATUS } from './types/model/antigravityProblems';
import { ANTIGRAVITY_RUN_WAIT_STATUS } from './types/model/antigravitySignIn';
import { withLiveOutput } from './utils/liveOutput';
import { isStatusLine } from './utils/statusLine';
import { factsOf } from './utils/stepLineOf';

function waitOf({ kind, state }: ModelStatusEvent): ChatRun['waitsFor'] {
  if (state === 'compacting') return 'room';
  if (kind === 'api_retry') return 'claude';
  if (kind === 'rate_limit_event' && state === 'rejected') return 'claude-limit';
  if (kind === ANTIGRAVITY_RUN_WAIT_STATUS && state === 'waiting') return 'antigravity';
  if (kind === ANTIGRAVITY_RESTART_STATUS && state === 'restarting') return 'antigravity-restart';
  if (kind === A2A_UNREACHABLE_STATUS && state === 'waiting') return 'agent';
  if (kind === FLEET_UNREACHABLE_STATUS && state === 'waiting') return 'machine';
  if (kind === APP_UPDATE_WAIT_STATUS && state === 'waiting') return 'app';
  if (kind === APP_AWAY_WAIT_STATUS && state === 'waiting') return 'machine-soon';
  return undefined;
}

/** Only a run that begins says that these waits are over. */
const heldBack = new Set<ChatRun['waitsFor']>(['place', 'memory', 'busy', 'automation', 'test']);

/** A machine that is away is asked again and again. Only what comes from it, or another AI, ends the wait for it. */
const endsWaitForMachine = (event: ExecutionEvent): boolean =>
  /^(run:|recovery:retry|model:(status|delta))/.test(event.type) || (event.type === 'message' && event.message.role !== 'user');

/** Any other wait is over with the next thing that happens. */
function goesOn(run: ChatRun | undefined, event: ExecutionEvent): ChatRun | undefined {
  if (run?.retryAt === undefined && run?.waitsFor === undefined) return run;
  if (heldBack.has(run.waitsFor) && !event.type.startsWith('run:')) return run;
  if (run.waitsFor === 'machine' && !endsWaitForMachine(event)) return run;
  if (event.type === 'recovery:retry' || (event.type === 'model:status' && event.kind === 'accounting')) return run;
  const { retryAt: _retryAt, aiSaid: _aiSaid, there: _there, waitsFor: _waitsFor, held: _held, app: _app, waitingCall: _waitingCall, automation: _automation, agent: _agent, ...rest } = run;
  return rest;
}

function withStep(run: ChatRun | undefined, event: ExecutionEvent, id: string, facts: Partial<StepLine>): ChatRun {
  const { steps, ...rest }: ChatRun = run ?? { id: runIdOf(event), startedAt: event.timestamp, steps: [] };
  return {
    ...rest,
    steps: steps.some(step => step.id === id)
      ? steps.map(step => step.id === id ? { ...step, ...facts } : step)
      : [...steps, { id, toolName: '', startedAt: event.timestamp, state: 'working', ...facts }],
  };
}

function afterHelperEvent(run: ChatRun | undefined, event: ExecutionEvent): ChatRun | undefined {
  if (event.depth !== 1 || (event.type !== 'subflow:start' && event.type !== 'subflow:done' && event.type !== 'recovery:retry')) return run;
  const id = `${event.laneRun ?? event.node?.nodeId ?? ('subflowId' in event ? event.subflowId : '')}:${event.laneIndex ?? 0}`;
  if (event.type === 'recovery:retry') {
    return run?.steps.some(step => step.id === id) ? withStep(run, event, id, { retryAt: event.retryAt }) : run;
  }
  return withStep(run, event, id, {
    toolName: 'subflow',
    ...(event.laneConversationId ? { helperChat: event.laneConversationId } : {}),
    ...(event.laneTitle ? { helperName: event.laneTitle } : {}),
    ...(event.type === 'subflow:start'
      ? {
          startedAt: event.timestamp,
          endedAt: undefined,
          state: 'working',
          ...(event.laneTitle || !event.subflowName ? {} : { helperName: event.subflowName }),
        }
      : { endedAt: event.timestamp, state: event.status === 'error' ? 'failed' : 'done' }),
  });
}

/** The work that ended begins again with this answer of the person. */
export const beginningAgain = (answerId: string, startedAt: number): ChatRun => ({ id: `begins-${answerId}`, startedAt, steps: [] });

export const isBeginningAgain = (run: ChatRun | undefined): boolean => run?.id.startsWith('begins-') ?? false;

/** Its work has not begun: it waits for its turn. */
export const isHeldBeforeItBegan = (run: ChatRun | undefined): boolean => run?.id.startsWith('held-') ?? false;

/** Nobody works on it at this moment, and it goes on by itself: another automation, too much work or too little memory comes first. */
export const waitsForItsTurn = (run: ChatRun | undefined): boolean =>
  run?.waitsFor === 'automation' || run?.waitsFor === 'place' || run?.waitsFor === 'memory' || run?.waitsFor === 'busy';

export const runIdOf = ({ seq }: Pick<ExecutionEvent, 'seq'>): string => `run-${seq}`;

const HEARD_EVERY = 10_000;

/** That a command still runs is no news. What came is noted now and then, so that the page is not painted again for every word. */
function withSignOfLife(run: ChatRun | undefined, event: ExecutionEvent): ChatRun | undefined {
  if (!run || event.timestamp - (run.heardAt ?? run.startedAt) < HEARD_EVERY) return run;
  return event.type === 'tool:progress' && isStatusLine(event.message ?? '') ? run : { ...run, heardAt: event.timestamp };
}

/** What a chat is working on after this event. The page and the server both know it from here. */
export const chatRunAfter = (before: ChatRun | undefined, event: ExecutionEvent): ChatRun | undefined =>
  withSignOfLife(workAfter(before, event), event);

function workAfter(before: ChatRun | undefined, event: ExecutionEvent): ChatRun | undefined {
  const run = goesOn(before, event);
  if (event.depth) return afterHelperEvent(run, event);
  switch (event.type) {
    case 'run:held': {
      const { waitsFor: _before, automation: _name, agent: _agent, ...works } = run ?? { id: `held-${event.seq}`, startedAt: event.timestamp, steps: [] };
      if (event.over) return isHeldBeforeItBegan(works) ? undefined : works;
      return {
        ...works,
        waitsFor: event.waitsFor ?? 'automation',
        ...(event.automation ? { automation: event.automation.name } : {}),
        ...(event.agent ? { agent: event.agent } : {}),
      };
    }
    case 'run:begins': return beginningAgain(event.id, run?.startedAt ?? event.timestamp);
    case 'run:start': return {
      id: runIdOf(event), startedAt: event.timestamp, steps: [], ...(event.answeredBy ? { answeredBy: event.answeredBy } : {}),
    };
    case 'node:enter': return run && { ...run, at: { step: event.node.nodeId } };
    case 'model:start': return run && event.node && event.model ? {
      ...run, at: { step: event.node.nodeId, ai: event.model, ...(event.insteadOf ? { insteadOf: event.insteadOf } : {}) },
    } : run;
    case 'message': return run && event.message.answeredBy ? { ...run, answeredBy: event.message.answeredBy } : run;
    case 'run:paused': return run && { ...run, waitsFor: 'test', held: event.held };
    case 'run:done': return undefined;
    case 'recovery:retry': return run && { ...run, retryAt: event.retryAt, aiSaid: event.failure.message, there: event.failure.fleet };
    case 'model:status': {
      const waitsFor = waitOf(event);
      return run && waitsFor ? { ...run, waitsFor, app: event.app, ...(event.there ? { there: event.there } : {}), ...(event.toolCallId ? { waitingCall: event.toolCallId } : {}) } : run;
    }
    case 'tool:progress': {
      const said = event.message?.trim().split(/\r?\n/).at(-1);
      const step = run?.steps.find(({ id }) => id === event.toolCallId);
      return said && !isStatusLine(said) && step
        ? withStep(run, event, step.id, { said, output: withLiveOutput(step.output ?? '', event.message!), retryAt: undefined }) : run;
    }
    case 'tool:call': return withStep(run, event, event.toolCallId, { ...factsOf(event), arguments: event.args });
    case 'tool:result':
      return withStep(run, event, event.toolCallId, {
        ...factsOf(event),
        endedAt: event.timestamp,
        state: event.isError ? 'failed' : 'done',
        output: undefined,
      });
    default: return run;
  }
}
