import { withWorkspaceRoute } from '@/app/api/_workspace';
import crypto from 'crypto';
import { validate as isUuid } from 'uuid';
import { NextRequest, NextResponse } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import {
  appendAsOne,
  projectModelContextMessages,
  projectMessages,
  withConversationLogEvents,
} from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { rememberTakenOut } from '@/backend/execution/flow/chatOutbox';
import { removeFromChat } from '@/backend/execution/flow/removeFromChat';
import type { SharedState } from '@/backend/execution/flow/types';
import { noteCorrection } from '@/backend/execution/flow/chatVersions';
import { messageText } from '@/utils/shared/edgeConditions';
import { bringBackFiles, changedFiles, differencesOf } from '@/backend/services/earlierFiles/changedFiles';
import type { BroughtBackFiles, FileChange } from '@/shared/types/earlierFiles';
import { StorageKey } from '@/shared/types/storage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent, RawExecutionEvent } from '@/shared/types/execution/events';
import { seenPartOf, type SeenPart } from '@/shared/utils/talkTurns';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusal } from '@/shared/refusal';

const ACTIVE_STATUSES = new Set(['running', 'awaiting_tool_approval', 'paused_debug']);

type RestoreMode = 'chat-and-files' | 'files-only' | 'chat-only';
type RestoreOperation = NonNullable<SharedState['revertOperations']>[string];

interface RestoreRequest {
  messageId?: string;
  previewId?: string;
  /** Made by the caller, so that the same request can be made again when its answer was lost. */
  operationId?: string;
  /** `files-again`: only `files`, which another program held before. */
  action?: 'undo' | 'files-again';
  files?: string[];
  mode?: RestoreMode;
}

interface RestoreContext {
  events: ExecutionEvent[];
  messages: FlujoChatMessage[];
  selectedIndex: number;
  /** When the selected message came. */
  since: number;
}

interface RestorePlan {
  preview: {
    messageId: string;
    previewId: string;
    files: FileChange[];
    /** A command or an app can have changed files FLUJO does not see. */
    isElsewhere: boolean;
    seen: SeenPart;
  };
  chatHeadMessageIds: string[];
  chatTailMessageIds: string[];
}

function restoresFiles(mode: RestoreMode): boolean {
  return mode === 'chat-and-files' || mode === 'files-only';
}

function restoresChat(mode: RestoreMode): boolean {
  return mode === 'chat-and-files' || mode === 'chat-only';
}

function isRestoreMode(value: unknown): value is RestoreMode {
  return value === 'chat-and-files' || value === 'files-only' || value === 'chat-only';
}

async function withRestoreContext<T>(conversationId: string, messageId: string, consume: (context: RestoreContext | null) => Promise<T>): Promise<T> {
  return withConversationLogEvents(conversationId, async events => {
    if (!events) return consume(null);
    const messages = projectMessages(events);
    const selectedIndex = messages.findIndex(message => message.id === messageId);
    if (selectedIndex < 0) return consume(null);
    const since = events.find(event => event.type === 'message' && event.message.id === messageId)?.timestamp
      ?? messages[selectedIndex].timestamp;
    return consume({ events, messages, selectedIndex, since });
  });
}

async function buildPlan(conversationId: string, context: RestoreContext): Promise<RestorePlan> {
  const changes = await changedFiles({ chat: conversationId, since: context.since });
  const files = changes.files.filter(({ isOutOfReach }) => !isOutOfReach);
  const isElsewhere = changes.isElsewhere || files.length < changes.files.length;
  const chatHeadMessageIds = context.messages.slice(0, context.selectedIndex).map(message => message.id);
  const chatTailMessageIds = context.messages.slice(context.selectedIndex).map(message => message.id);
  const previewId = crypto
    .createHash('sha256')
    .update(JSON.stringify([
      conversationId,
      context.messages[context.selectedIndex].id,
      chatHeadMessageIds,
      chatTailMessageIds,
      files.map(({ path, kind, at, isChangedSince, isThere }) => [path, kind, at, isChangedSince, isThere]),
    ]))
    .digest('hex');

  return {
    preview: {
      messageId: context.messages[context.selectedIndex].id,
      previewId,
      files,
      isElsewhere,
      seen: seenPartOf(context.messages.slice(context.selectedIndex)),
    },
    chatHeadMessageIds,
    chatTailMessageIds,
  };
}

function latestMessageEvents(
  events: ExecutionEvent[],
  orderedIds: string[],
): Array<{ message: FlujoChatMessage; depth?: number }> | null {
  const wanted = new Set(orderedIds);
  const latest = new Map<string, { message: FlujoChatMessage; depth?: number }>();
  for (const event of events) {
    if (event.type !== 'message' || !wanted.has(event.message.id)) continue;
    latest.set(event.message.id, {
      message: event.message,
      ...(event.depth ? { depth: event.depth } : {}),
    });
  }
  const restored = orderedIds.map(id => latest.get(id));
  return restored.every(Boolean)
    ? restored as Array<{ message: FlujoChatMessage; depth?: number }>
    : null;
}

function runningConflict() {
  return NextResponse.json(
    refusal('chat-still-works', 'Wait for the conversation to stop before restoring it'),
    { status: 409 },
  );
}

const namesOf = (held: RestoreOperation['held'] = {}) => Object.keys(held);
const heldOf = ({ files }: BroughtBackFiles): Record<string, string> =>
  Object.fromEntries(files.filter(({ outcome }) => outcome === 'held').map(({ shown, path }) => [shown, path]));

function restored(operationId: string, { mode = 'files-only', held }: RestoreOperation) {
  return NextResponse.json({
    operationId,
    restoredChat: restoresChat(mode),
    restoredFiles: restoresFiles(mode),
    filesLeft: namesOf(held),
  });
}

function cannotBeUndoneAnyMore() {
  return NextResponse.json(refusal('chat-went-on', 'The chat went on after the restore, so it can no longer be undone'), { status: 410 });
}

/** An agent with memory looks after the chats it answers in; one it only answered in before is opened on this computer. */
function refusedForMemoryAgent(request: NextRequest, state: SharedState): NextResponse | null {
  const notThisComputer = isPersonaOwnedConversationState(state) ? assertLocalRequest(request, { strictLoopback: true }) : null;
  if (notThisComputer || !isAnsweredByPersona(state)) return notThisComputer;
  return NextResponse.json(
    refusal('agent-keeps-chat', 'Persona-owned conversation controls require the Persona dispatcher.'),
    { status: 409 },
  );
}

/** The answer to a request that changes nothing: it was done before, or it cannot be done now. */
function answerWithoutWork(state: SharedState, { action, operationId }: RestoreRequest): NextResponse | undefined {
  const operation = operationId ? state.revertOperations?.[operationId] : undefined;
  if (operation && action !== 'undo') return restored(operationId!, operation);
  if (operation?.undoneAt) return NextResponse.json({ filesLeft: namesOf(operation.held) });
  if (!state.status || !ACTIVE_STATUSES.has(state.status)) return undefined;
  return action === 'undo' && restoresChat(operation?.mode ?? 'files-only') ? cannotBeUndoneAnyMore() : runningConflict();
}

/** Nothing of the chat changes, so it does not matter whether an agent works in it. */
async function putFilesBackAgain(chat: string, { back, undo, since, held = {} }: RestoreOperation, wanted: unknown): Promise<NextResponse> {
  const paths = Array.isArray(wanted) ? wanted.flatMap(name => held[String(name)] ?? []) : [];
  if (back === undefined || paths.length === 0) return NextResponse.json(refusal('files-not-restorable', 'These files did not wait to be put back'), { status: 409 });
  const files = await (undo === undefined
    ? bringBackFiles({ chat, since }, { chat, paths, again: back })
    : bringBackFiles({ chat, calls: [back] }, { chat, paths, again: undo }));
  return NextResponse.json({ filesLeft: namesOf(heldOf(files)) });
}

/** What going back to a message would change, or with `path` the lines of one of these files. */
async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { conversationId } = await params;
  const messageId = request.nextUrl.searchParams.get('messageId');
  if (!messageId) return NextResponse.json({ error: 'messageId is required' }, { status: 400 });
  const path = request.nextUrl.searchParams.get('path');
  const state = await loadConversationState(conversationId);
  if (!state) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
  const refused = refusedForMemoryAgent(request, state);
  if (refused) return refused;
  if (state.status && ACTIVE_STATUSES.has(state.status)) return runningConflict();
  return withRestoreContext(conversationId, messageId, async context => {
    if (!context) return NextResponse.json(refusal('message-gone', 'Message not found in conversation'), { status: 404 });
    if (path) return NextResponse.json((await differencesOf({ chat: conversationId, since: context.since }, [path])).get(path) ?? { added: 0, removed: 0, lines: [] });
    return NextResponse.json((await buildPlan(conversationId, context)).preview);
  });
}

async function undoRestore(conversationId: string, state: SharedState, operation: RestoreOperation): Promise<NextResponse> {
  const mode = operation.mode ?? 'files-only';
  const executeUndo = async (events: ExecutionEvent[] | undefined) => {
    let restoredMessages: Array<{ message: FlujoChatMessage; depth?: number }> | null = null;
    if (restoresChat(mode)) {
      if (!events || !operation.chatHeadMessageIds || !operation.chatTailMessageIds) {
        return NextResponse.json(refusal('files-not-restorable', 'Chat undo data is unavailable'), { status: 409 });
      }
      const head = JSON.stringify(operation.chatHeadMessageIds);
      const unchanged = [projectMessages, projectModelContextMessages]
        .some(project => JSON.stringify(project(events).map(message => message.id)) === head);
      if (!unchanged) return cannotBeUndoneAnyMore();
      restoredMessages = latestMessageEvents(events, operation.chatTailMessageIds);
      if (!restoredMessages) {
        return NextResponse.json(refusal('files-not-restorable', 'Original chat messages are unavailable'), { status: 409 });
      }
    }

    if (restoresFiles(mode)) {
      if (operation.back === undefined) return NextResponse.json(refusal('files-not-restorable', 'File undo data is unavailable'), { status: 409 });
      const files = await bringBackFiles({ chat: conversationId, calls: [operation.back] }, { chat: conversationId });
      operation.undo = files.id;
      operation.held = heldOf(files);
    }

    if (restoredMessages) {
      const rawMessages: RawExecutionEvent[] = restoredMessages.map(({ message, depth }) => ({
        type: 'message',
        message,
        ...(depth ? { depth } : {}),
      }));
      await appendAsOne(state, rawMessages);
      const existingIds = new Set(state.messages.map(message => message.id));
      state.messages.push(...restoredMessages
        .filter(({ message, depth }) => !depth && !existingIds.has(message.id))
        .map(({ message }) => message));
      state.currentNodeId = [...restoredMessages]
        .reverse()
        .find(({ message, depth }) => !depth && message.processNodeId)
        ?.message.processNodeId ?? state.currentNodeId;
      const lastUser = [...state.messages].reverse().find(message => message.role === 'user');
      state.lastUserMessageAt = lastUser?.timestamp;
      noteCorrection(state, restoredMessages.filter(({ depth }) => !depth).map(({ message }) => message));
    }

    operation.undoneAt = Date.now();
    state.updatedAt = Date.now();
    FlowExecutor.conversationStates.set(conversationId, state);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
    return NextResponse.json({ filesLeft: namesOf(operation.held) });
  };
  return restoresChat(mode)
    ? withConversationLogEvents(conversationId, executeUndo)
    : executeUndo(undefined);
}

async function restore(conversationId: string, state: SharedState, body: RestoreRequest): Promise<NextResponse> {
  if (!body.messageId || !body.previewId || !isRestoreMode(body.mode)) {
    return NextResponse.json(
      { error: 'messageId, previewId, and a valid restore mode are required' },
      { status: 400 },
    );
  }
  const mode = body.mode;
  const messageId = body.messageId;
  return withRestoreContext(conversationId, messageId, async context => {
    if (!context) return NextResponse.json(refusal('message-gone', 'Message not found in conversation'), { status: 404 });
    const plan = await buildPlan(conversationId, context);
    if (plan.preview.previewId !== body.previewId) {
      return NextResponse.json(
        refusal('OPTIONS_CHANGED', 'The chat or its files changed after preview; refresh and review again'),
        { status: 409 },
      );
    }
    if (restoresFiles(mode) && plan.preview.files.length === 0) {
      return NextResponse.json(refusal('files-not-restorable', 'No file changed after this message'), { status: 409 });
    }

    let files: Pick<RestoreOperation, 'since' | 'back' | 'held'> = {};
    if (restoresFiles(mode)) {
      const { since } = context;
      const done = await bringBackFiles({ chat: conversationId, since }, { chat: conversationId });
      files = { since, back: done.id, held: heldOf(done) };
    }

    if (restoresChat(mode)) {
      const { messages, selectedIndex } = context;
      await rememberTakenOut(conversationId, messages.slice(selectedIndex));
      await appendAsOne(state, removeFromChat(state, messages.slice(0, selectedIndex), messages.slice(selectedIndex)));
    }

    const operationId = body.operationId ?? crypto.randomUUID();
    const operation: RestoreOperation = {
      messageId,
      mode,
      ...files,
      ...(restoresChat(mode)
        ? {
            chatHeadMessageIds: plan.chatHeadMessageIds,
            chatTailMessageIds: plan.chatTailMessageIds,
          }
        : {}),
      createdAt: Date.now(),
    };
    state.revertOperations = { ...state.revertOperations, [operationId]: operation };
    state.updatedAt = Date.now();
    FlowExecutor.conversationStates.set(conversationId, state);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
    return restored(operationId, operation);
  });
}

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  const body = await readJsonBodyOr(request, ({})) as RestoreRequest;
  if (body.action !== 'undo' && body.operationId !== undefined && !isUuid(body.operationId)) {
    return NextResponse.json({ error: 'operationId must be a UUID' }, { status: 400 });
  }
  if (body.action === 'files-again') {
    const state = await loadConversationState(conversationId, { throwOnReadError: true });
    const operation = state?.revertOperations?.[body.operationId ?? ''];
    if (!state || !operation) return NextResponse.json({ error: 'Undo operation not found' }, { status: 404 });
    return refusedForMemoryAgent(request, state) ?? putFilesBackAgain(conversationId, operation, body.files);
  }
  // A run holds the chat until it ends: nobody waits that long for a no.
  const live = FlowExecutor.conversationStates.get(conversationId);
  const early = live?.status === 'running' ? refusedForMemoryAgent(request, live) ?? answerWithoutWork(live, body) : undefined;
  if (early) return early;

  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId, { throwOnReadError: true });
    if (!state) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
    const answer = refusedForMemoryAgent(request, state) ?? answerWithoutWork(state, body);
    if (answer) return answer;
    if (body.action !== 'undo') return restore(conversationId, state, body);
    const operation = body.operationId ? state.revertOperations?.[body.operationId] : undefined;
    return operation
      ? undoRestore(conversationId, state, operation)
      : NextResponse.json({ error: 'Undo operation not found' }, { status: 404 });
  });
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
