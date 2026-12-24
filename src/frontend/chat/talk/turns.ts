import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import type { StepKind, StepLine, TalkSlot, TalkTurn, TurnWork } from './types';

interface TurnBuilder {
  id: string;
  startedAt: number;
  request?: FlujoChatMessage;
  answers: FlujoChatMessage[];
  events: ExecutionEvent[];
  toolMessages: FlujoChatMessage[];
}

function contentText(message: FlujoChatMessage): string {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content.map(part => {
    if (!part || typeof part !== 'object') return '';
    const value = part as { text?: unknown };
    return typeof value.text === 'string' ? value.text : '';
  }).join('');
}

function toolKind(name: string): StepKind {
  const plain = name.split('__').at(-1)?.toLowerCase() ?? name.toLowerCase();
  if (/read|view|get_file|resource/.test(plain)) return 'read';
  if (/write|edit|patch|delete|move|create/.test(plain)) return 'write';
  if (/search|grep|glob|find|list/.test(plain)) return 'search';
  if (/exec|run|bash|shell|terminal|command/.test(plain)) return 'run';
  if (/question|ask|input/.test(plain)) return 'ask';
  if (/helper|agent|subflow|handoff/.test(plain)) return 'helper';
  if (/think|plan/.test(plain)) return 'think';
  return 'app';
}

function findStep(steps: StepLine[], id: string): StepLine | undefined {
  for (const step of steps) {
    if (step.id === id) return step;
    const nested = findStep(step.children, id);
    if (nested) return nested;
  }
  return undefined;
}

function activeHelper(steps: StepLine[]): StepLine | undefined {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    const child = activeHelper(step.children);
    if (child) return child;
    if (step.kind === 'helper' && step.state === 'working') return step;
  }
  return undefined;
}

function finishOpenSteps(steps: StepLine[], state: 'done' | 'failed', endedAt: number): void {
  for (const step of steps) {
    finishOpenSteps(step.children, state, endedAt);
    if (step.state === 'working') {
      step.state = state;
      step.endedAt = endedAt;
    }
  }
}

function helperId(event: Extract<ExecutionEvent, { type: 'subflow:start' | 'subflow:done' }>): string {
  return `helper:${event.laneRun ?? event.subflowId}:${event.laneIndex ?? 0}`;
}

function workOf(builder: TurnBuilder): { work: TurnWork; slots: TalkSlot[] } {
  const steps: StepLine[] = [];
  const slots: TalkSlot[] = [];
  const changedFiles = new Map<string, { path: string; status: string }>();
  let state: TurnWork['state'] = 'none';
  let startedAt: number | undefined;
  let endedAt: number | undefined;
  let error: string | undefined;

  for (const event of builder.events) {
    if (event.type === 'run:start') {
      state = 'working';
      startedAt ??= event.timestamp;
      continue;
    }
    if (event.type === 'tool:call') {
      state = 'working';
      startedAt ??= event.timestamp;
      const step: StepLine = {
        id: event.toolCallId,
        kind: toolKind(event.name),
        toolName: event.name,
        arguments: event.args,
        startedAt: event.timestamp,
        state: 'working',
        children: [],
      };
      const parent = (event.depth ?? 0) > 0 ? activeHelper(steps) : undefined;
      (parent?.children ?? steps).push(step);
      continue;
    }
    if (event.type === 'tool:result') {
      const step = findStep(steps, event.toolCallId);
      if (step) {
        step.endedAt = event.timestamp;
        step.state = event.isError ? 'failed' : 'done';
        step.error = event.isError ? event.result : undefined;
      }
      continue;
    }
    if (event.type === 'subflow:start') {
      state = 'working';
      startedAt ??= event.timestamp;
      const helper: StepLine = {
        id: helperId(event),
        kind: 'helper',
        toolName: 'helper',
        startedAt: event.timestamp,
        state: 'working',
        helperChat: event.laneConversationId,
        helperName: event.laneTitle ?? event.subflowName,
        children: [],
      };
      const parent = (event.depth ?? 0) > 0 ? activeHelper(steps) : undefined;
      (parent?.children ?? steps).push(helper);
      continue;
    }
    if (event.type === 'subflow:done') {
      const helper = findStep(steps, helperId(event));
      if (helper) {
        helper.endedAt = event.timestamp;
        helper.state = event.status === 'error' ? 'failed' : 'done';
      }
      continue;
    }
    if (event.type === 'node:changed-files') {
      for (const file of event.changedFiles) changedFiles.set(file.path, file);
      continue;
    }
    if (event.type === 'run:awaiting_question') {
      slots.push({ id: event.questionId, kind: 'question', event });
      continue;
    }
    if (event.type === 'run:awaiting_approval') {
      slots.push({ id: `approval:${event.seq}`, kind: 'approval', event });
      continue;
    }
    if (event.type === 'workflow:update') {
      slots.push({ id: `workflow:${event.runId}`, kind: 'workflow', event });
      continue;
    }
    if (event.type === 'error') {
      state = 'failed';
      error = event.message;
      endedAt = event.timestamp;
      finishOpenSteps(steps, 'failed', event.timestamp);
      continue;
    }
    if (event.type === 'run:done') {
      state = event.status === 'error' ? 'failed' : 'finished';
      endedAt = event.timestamp;
      error = event.error?.message ?? error;
      finishOpenSteps(steps, event.status === 'error' ? 'failed' : 'done', event.timestamp);
    }
  }

  for (const message of [...builder.answers, ...builder.toolMessages]) {
    for (const file of message.changedFiles ?? []) changedFiles.set(file.path, file);
    if (message.ui) slots.push({ id: `app:${message.id}`, kind: 'app', message });
  }

  for (const message of builder.answers) {
    for (const call of message.tool_calls ?? []) {
      if (findStep(steps, call.id)) continue;
      const destination = message.mcpToolCalls?.[call.id];
      steps.push({
        id: call.id,
        kind: toolKind(destination?.toolName ?? call.function.name),
        toolName: destination?.toolName ?? call.function.name,
        arguments: call.function.arguments,
        startedAt: message.timestamp,
        endedAt: state === 'working' ? undefined : message.timestamp,
        state: state === 'working' ? 'working' : 'done',
        children: [],
      });
    }
  }

  for (const message of builder.toolMessages) {
    const toolCallId = (message as { tool_call_id?: unknown }).tool_call_id;
    if (typeof toolCallId !== 'string') continue;
    const step = findStep(steps, toolCallId);
    if (step) {
      step.endedAt = message.timestamp;
      step.state = 'done';
    }
  }

  const files = [...changedFiles.values()];
  if (files.length > 0) slots.push({ id: `files:${builder.id}`, kind: 'files', files });
  if (state === 'none' && steps.length > 0) state = 'finished';

  return {
    work: { state, startedAt, endedAt, steps, changedFiles: files, error },
    slots,
  };
}

function builderFor(
  builders: TurnBuilder[],
  timestamp: number,
): TurnBuilder {
  for (let index = builders.length - 1; index >= 0; index -= 1) {
    if (builders[index].startedAt <= timestamp) return builders[index];
  }
  if (builders.length > 0) return builders[0];
  const implicit: TurnBuilder = {
    id: 'turn:initial',
    startedAt: timestamp,
    answers: [],
    events: [],
    toolMessages: [],
  };
  builders.push(implicit);
  return implicit;
}

function signatureOf(builder: TurnBuilder, work: TurnWork, slots: TalkSlot[]): string {
  return JSON.stringify({
    request: builder.request?.id,
    answers: builder.answers.map(message => [
      message.id,
      message.timestamp,
      contentText(message),
      message.changedFiles,
    ]),
    events: builder.events.map(event => [event.seq, event.type, event.timestamp]),
    work,
    slots: slots.map(slot => [slot.id, slot.kind]),
  });
}

export function turnsOf(
  messages: readonly FlujoChatMessage[],
  events: readonly ExecutionEvent[] = [],
  previous: readonly TalkTurn[] = [],
): TalkTurn[] {
  const orderedMessages = [...messages].sort((left, right) => (
    left.timestamp - right.timestamp || left.id.localeCompare(right.id)
  ));
  const builders: TurnBuilder[] = [];

  for (const message of orderedMessages) {
    if (message.role === 'user') {
      builders.push({
        id: message.id,
        startedAt: message.timestamp,
        request: message,
        answers: [],
        events: [],
        toolMessages: [],
      });
      continue;
    }
    const builder = builderFor(builders, message.timestamp);
    if (message.role === 'assistant' && contentText(message).trim()) {
      builder.answers.push(message);
    } else if (message.role === 'assistant' && message.tool_calls?.length) {
      builder.answers.push(message);
    } else if (message.role === 'tool') {
      builder.toolMessages.push(message);
    }
  }

  for (const item of [...events].sort((left, right) => (
    left.timestamp - right.timestamp || left.seq - right.seq
  ))) {
    builderFor(builders, item.timestamp).events.push(item);
  }

  const previousById = new Map(previous.map(turn => [turn.id, turn]));
  return builders.map(builder => {
    const { work, slots } = workOf(builder);
    const signature = signatureOf(builder, work, slots);
    const prior = previousById.get(builder.id);
    if (prior?.signature === signature) return prior;
    return {
      id: builder.id,
      startedAt: builder.startedAt,
      request: builder.request,
      answers: builder.answers,
      work,
      slots,
      signature,
    };
  });
}

export function createTurnProjector(): (
  messages: readonly FlujoChatMessage[],
  events: readonly ExecutionEvent[],
) => TalkTurn[] {
  let previous: TalkTurn[] = [];
  return (messages, events) => {
    const next = turnsOf(messages, events, previous);
    previous = next;
    return next;
  };
}
