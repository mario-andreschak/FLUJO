import type { ChatRun, StepLine } from './types/chatPage';
import type { ExecutionEvent } from './types/execution/events';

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
  if (event.depth !== 1 || (event.type !== 'subflow:start' && event.type !== 'subflow:done')) return run;
  const id = `${event.laneRun ?? event.node?.nodeId ?? event.subflowId}:${event.laneIndex ?? 0}`;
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

/** What a chat is working on after this event. The page and the server both know it from here. */
export function chatRunAfter(before: ChatRun | undefined, event: ExecutionEvent): ChatRun | undefined {
  let run = before;
  if (run?.retryAt !== undefined && event.type !== 'recovery:retry') {
    const { retryAt: _over, aiSaid: _said, ...goesOn } = run;
    run = goesOn;
  }
  if (event.depth) return afterHelperEvent(run, event);
  switch (event.type) {
    case 'run:start': return { id: `run-${event.seq}`, startedAt: event.timestamp, steps: [] };
    case 'run:done': return undefined;
    case 'recovery:retry': return run && { ...run, retryAt: event.retryAt, aiSaid: event.failure.message };
    case 'tool:call': return withStep(run, event, event.toolCallId, { toolName: event.name, arguments: event.args });
    case 'tool:result':
      return withStep(run, event, event.toolCallId, {
        toolName: event.name,
        endedAt: event.timestamp,
        state: event.isError ? 'failed' : 'done',
      });
    default: return run;
  }
}
