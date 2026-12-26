import type { ChatRun, StepLine } from './types/chatPage';
import type { ExecutionEvent, ModelStatusEvent } from './types/execution/events';
import { A2A_UNREACHABLE_STATUS } from './a2aModels';
import { FLEET_UNREACHABLE_STATUS } from './fleetModels';
import { APP_UPDATE_WAIT_STATUS } from './types/mcp/appWait';
import { ANTIGRAVITY_RESTART_STATUS } from './types/model/antigravityProblems';
import { ANTIGRAVITY_RUN_WAIT_STATUS } from './types/model/antigravitySignIn';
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
  return undefined;
}

/** Only a run that begins says that these waits are over. */
const heldBack = new Set<ChatRun['waitsFor']>(['place', 'automation', 'test']);

/** A machine that is away is asked again and again. Only what comes from it, or another AI, ends the wait for it. */
const endsWaitForMachine = (event: ExecutionEvent): boolean =>
  /^(run:|recovery:retry|model:(status|delta))/.test(event.type) || (event.type === 'message' && event.message.role !== 'user');

/** Any other wait is over with the next thing that happens. */
function goesOn(run: ChatRun | undefined, event: ExecutionEvent): ChatRun | undefined {
  if (run?.retryAt === undefined && run?.waitsFor === undefined) return run;
  if (heldBack.has(run.waitsFor) && !event.type.startsWith('run:')) return run;
  if (run.waitsFor === 'machine' && !endsWaitForMachine(event)) return run;
  if (event.type === 'recovery:retry' || (event.type === 'model:status' && event.kind === 'accounting')) return run;
  const { retryAt: _retryAt, aiSaid: _aiSaid, waitsFor: _waitsFor, app: _app, ...rest } = run;
  return rest;
}

function withStep(run: ChatRun | undefined, event: ExecutionEvent, id: string, facts: Partial<StepLine>): ChatRun {
  const { steps, ...rest }: ChatRun = run ?? { id: `run-${event.seq}`, startedAt: event.timestamp, steps: [] };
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

/** What a chat is working on after this event. The page and the server both know it from here. */
export function chatRunAfter(before: ChatRun | undefined, event: ExecutionEvent): ChatRun | undefined {
  const run = goesOn(before, event);
  if (event.depth) return afterHelperEvent(run, event);
  switch (event.type) {
    case 'run:held': {
      if (event.over) return run?.id.startsWith('held-') ? undefined : run;
      return { ...(run ?? { id: `held-${event.seq}`, startedAt: event.timestamp, steps: [] }), waitsFor: 'automation' };
    }
    case 'run:begins': return {
      ...beginningAgain(event.id, run?.startedAt ?? event.timestamp), ...(event.waitsFor ? { waitsFor: event.waitsFor } : {}),
    };
    case 'run:start': return {
      id: `run-${event.seq}`, startedAt: event.timestamp, steps: [], ...(event.answeredBy ? { answeredBy: event.answeredBy } : {}),
    };
    case 'message': return run && event.message.answeredBy ? { ...run, answeredBy: event.message.answeredBy } : run;
    case 'run:paused': return run && { ...run, waitsFor: 'test' };
    case 'run:done': return undefined;
    case 'recovery:retry': return run && { ...run, retryAt: event.retryAt, aiSaid: event.failure.message };
    case 'model:status': {
      const waitsFor = waitOf(event);
      return run && waitsFor ? { ...run, waitsFor, app: event.app } : run;
    }
    case 'tool:progress': {
      const said = event.message?.trim().split(/\r?\n/).at(-1);
      return said && run?.steps.some(step => step.id === event.toolCallId) ? withStep(run, event, event.toolCallId, { said, retryAt: undefined }) : run;
    }
    case 'tool:call': return withStep(run, event, event.toolCallId, { ...factsOf(event), arguments: event.args });
    case 'tool:result':
      return withStep(run, event, event.toolCallId, {
        ...factsOf(event),
        endedAt: event.timestamp,
        state: event.isError ? 'failed' : 'done',
      });
    default: return run;
  }
}
