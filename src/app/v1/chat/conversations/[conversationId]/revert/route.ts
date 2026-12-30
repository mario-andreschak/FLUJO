import { withWorkspaceRoute } from '@/app/api/_workspace';
import crypto from 'crypto';
import { validate as isUuid } from 'uuid';
import { NextRequest, NextResponse } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { appendAsOne, loggedBackwards, withLoggedMessages } from '@/backend/execution/flow/conversationLog';
import { placesInChat } from '@/backend/execution/flow/grownChat';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { loadConversationState, loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { rememberTakenOut } from '@/backend/execution/flow/chatOutbox';
import { removeFromChat } from '@/backend/execution/flow/removeFromChat';
import { usageOfMessages } from '@/backend/execution/flow/runUsage';
import { exchangeSaved, savedUpTo, type SavedBySteps } from '@/backend/execution/flow/savedBySteps';
import { eventsOfShownMessages, isInModelContext, LoggedMessages, shownMessages } from '@/backend/execution/flow/shownMessages';
import type { ChatEnd, SharedState } from '@/backend/execution/flow/types';
import { noteCorrection } from '@/backend/execution/flow/chatVersions';
import { holdChatGoalOnRevert, restoreChatGoalOnUndo } from '@/backend/services/chatGoals/chatGoalRuntime';
import { holdTeams, letHeldTeamsGoOn } from '@/backend/services/ultrateam/chatTeams';
import { bringBackFiles, changedFiles, differencesOf } from '@/backend/services/earlierFiles/changedFiles';
import type { BroughtBackFiles, FileChange } from '@/shared/types/earlierFiles';
import { StorageKey } from '@/shared/types/storage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent } from '@/shared/types/execution/events';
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

/** What a restore leaves and takes out. */
interface RestoreContext {
  head: FlujoChatMessage[];
  tail: FlujoChatMessage[];
  /** The versions of the chat that have the selected message, the first of the tail, when there are others, and when it came. */
  work: { versions?: string[]; since: number };
}

interface RestorePreview {
  messageId: string;
  previewId: string;
  files: FileChange[];
  /** A command or an app can have changed files FLUJO does not see. */
  isElsewhere: boolean;
  seen: SeenPart;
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

const endOf = (messages: readonly FlujoChatMessage[]): ChatEnd => ({ messages: messages.length, last: messages.at(-1)?.id });

/**
 * When a message was logged first. That is after it was made, so what is older than the message is not looked at, unless
 * the message was taken out before or the clock of whoever made it is ahead.
 */
async function cameAt(conversationId: string, { id, timestamp }: FlujoChatMessage): Promise<number> {
  let at: number | undefined;
  let wasThereBefore = false;
  for await (const event of loggedBackwards(conversationId)) {
    if (event.type === 'message' && event.message.id === id) [at, wasThereBefore] = [event.timestamp, false];
    else if (event.type === 'message:removed' && event.messageId === id) wasThereBefore = true;
    else if (at !== undefined && !wasThereBefore && event.timestamp < timestamp && timestamp <= at) break;
  }
  return at ?? timestamp;
}

/** All versions are one chat to the person, so what was done in any of them after a message goes back with it. */
async function workSince(conversationId: string, message: FlujoChatMessage): Promise<RestoreContext['work']> {
  const versions = [conversationId];
  for (const version of (await openConversationIndex()).versionsOf(conversationId)) {
    if (version === conversationId) continue;
    const state = await loadConversationStateReadOnly(version);
    if (state && shownMessages(await withLoggedMessages(state)).some(({ id }) => id === message.id)) versions.push(version);
  }
  const since = Math.min(...await Promise.all(versions.map(version => cameAt(version, message))));
  return versions.length > 1 ? { versions, since } : { since };
}

async function restoreContextOf(conversationId: string, state: SharedState, messageId: string): Promise<RestoreContext | undefined> {
  const messages = shownMessages(await withLoggedMessages(state));
  const selected = messages.findIndex(message => message.id === messageId);
  if (selected < 0) return undefined;
  return { head: messages.slice(0, selected), tail: messages.slice(selected), work: await workSince(conversationId, messages[selected]) };
}

async function previewOf(conversationId: string, { head, tail, work }: RestoreContext): Promise<RestorePreview> {
  const changes = await changedFiles({ chat: conversationId, ...work });
  const files = changes.files.filter(({ isOutOfReach }) => !isOutOfReach);
  const isElsewhere = changes.isElsewhere || files.length < changes.files.length;
  const previewId = crypto
    .createHash('sha256')
    .update(JSON.stringify([
      conversationId,
      endOf(head),
      tail.map(message => message.id),
      files.map(({ path, kind, at, isChangedSince, isThere }) => [path, kind, at, isChangedSince, isThere]),
    ]))
    .digest('hex');
  return { messageId: tail[0].id, previewId, files, isElsewhere, seen: seenPartOf(tail) };
}

/** The chat did not go on after the restore, as the person sees it or as its AI does. */
function isAsRestored(state: SharedState, { chatHead, chatHeadMessageIds = [] }: RestoreOperation): boolean {
  const { messages, last } = chatHead ?? { messages: chatHeadMessageIds.length, last: chatHeadMessageIds.at(-1) };
  return [shownMessages(state), state.messages.filter(({ role }) => role !== 'system')]
    .some(now => now.length === messages && now.at(-1)?.id === last);
}

/** Whether the chat already holds the restored messages again and nothing after them. */
function isAsUndone(
  state: SharedState,
  { chatHead, chatHeadMessageIds = [] }: RestoreOperation,
  restoredMessages: readonly FlujoChatMessage[],
): boolean {
  const { messages, last } = chatHead ?? { messages: chatHeadMessageIds.length, last: chatHeadMessageIds.at(-1) };
  const shown = shownMessages(state);
  return shown.length === messages + restoredMessages.length
    && shown.slice(0, messages).at(-1)?.id === last
    && restoredMessages.every((message, index) =>
      shown[messages + index]?.id === message.id && shown[messages + index]?.timestamp === message.timestamp);
}

/** What a restore took out, as it was logged last. Undefined when something of it is not in the log. */
async function takenOut(conversationId: string, { chatTail, chatTailMessageIds }: RestoreOperation): Promise<FlujoChatMessage[] | undefined> {
  const removed: string[] = [];
  let ids = chatTailMessageIds;
  let skippingRemoved = Boolean(ids);
  let missing = new Set(ids);
  const events: ExecutionEvent[] = [];
  for await (const event of loggedBackwards(conversationId)) {
    if (ids && missing.size === 0) break;
    if (!ids) {
      if (event.type !== 'message:removed' || !event.fromChat) continue;
      removed.push(event.messageId);
      if (event.messageId !== chatTail?.first || removed.length < chatTail.messages) continue;
      ids = removed.slice(-chatTail.messages).reverse();
      missing = new Set(ids);
      continue;
    }
    if (skippingRemoved) {
      if (event.type === 'message:removed' && event.fromChat && missing.has(event.messageId)) continue;
      skippingRemoved = false;
    }
    events.push(event);
    if (event.type === 'message') missing.delete(event.message.id);
  }
  if (!ids || missing.size > 0) return undefined;
  const logged = new LoggedMessages('shown');
  for (const event of events.reverse()) logged.accept(event);
  const messages = ids.flatMap(id => logged.get(id) ?? []);
  return messages.length === ids.length ? messages : undefined;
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
async function putFilesBackAgain(
  chat: string,
  state: SharedState,
  operationId: string,
  operation: RestoreOperation,
  wanted: unknown,
): Promise<NextResponse> {
  const { back, undo, since, versions, held = {} } = operation;
  const paths = Array.isArray(wanted) ? wanted.flatMap(name => held[String(name)] ?? []) : [];
  if (back === undefined || paths.length === 0) return NextResponse.json(refusal('files-not-restorable', 'These files did not wait to be put back'), { status: 409 });
  const files = await (undo === undefined
    ? bringBackFiles({ chat, versions, since }, { chat, paths, again: back })
    : bringBackFiles({ chat, versions, calls: [back] }, { chat, paths, again: undo }));
  const tried = new Set(paths);
  const stillHeld = {
    ...Object.fromEntries(Object.entries(held).filter(([, file]) => !tried.has(file))),
    ...heldOf(files),
  };
  operation.held = stillHeld;
  const current = FlowExecutor.conversationStates.get(chat) ?? state;
  if (current.revertOperations?.[operationId]) current.revertOperations[operationId].held = stillHeld;
  if (!current.status || !ACTIVE_STATUSES.has(current.status)) {
    current.updatedAt = Date.now();
    FlowExecutor.conversationStates.set(chat, current);
    await persistConversationState(`conversations/${chat}` as StorageKey, current);
  }
  return NextResponse.json({ filesLeft: namesOf(stillHeld) });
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
  const context = await restoreContextOf(conversationId, state, messageId);
  if (!context) return NextResponse.json(refusal('message-gone', 'Message not found in conversation'), { status: 404 });
  if (path) return NextResponse.json((await differencesOf({ chat: conversationId, ...context.work }, [path])).get(path) ?? { added: 0, removed: 0, lines: [] });
  return NextResponse.json(await previewOf(conversationId, context));
}

async function undoRestore(conversationId: string, state: SharedState, operation: RestoreOperation): Promise<NextResponse> {
  const mode = operation.mode ?? 'files-only';
  let restoredMessages: FlujoChatMessage[] | undefined;
  let chatNeedsLog = false;
  if (restoresChat(mode)) {
    const asRestored = isAsRestored(state, operation);
    restoredMessages = await takenOut(conversationId, operation);
    if (!asRestored && (!restoredMessages || !isAsUndone(state, operation, restoredMessages))) {
      return cannotBeUndoneAnyMore();
    }
    if (!restoredMessages) {
      return NextResponse.json(refusal('files-not-restorable', 'Original chat messages are unavailable'), { status: 409 });
    }
    chatNeedsLog = asRestored;
  }
  if (restoresFiles(mode) && operation.back === undefined) {
    return NextResponse.json(refusal('files-not-restorable', 'File undo data is unavailable'), { status: 409 });
  }

  if (restoredMessages) {
    if (chatNeedsLog) await appendAsOne(state, eventsOfShownMessages(restoredMessages));
    const inChat = placesInChat(state.messages);
    const own = restoredMessages.filter(message => !message.depth);
    const back = restoredMessages.filter(message => isInModelContext(message) && !inChat.has(message.id));
    if (back.length > 0) state.messages = [...state.messages, ...back];
    state.usage = usageOfMessages(shownMessages(await withLoggedMessages(state)));
    state.currentNodeId = own.findLast(message => message.processNodeId)?.processNodeId ?? state.currentNodeId;
    state.lastUserMessageAt = state.messages.findLast(message => message.role === 'user')?.timestamp;
    if (operation.versionBefore) state.versionOf = structuredClone(operation.versionBefore);
    else noteCorrection(state, own);
    if (operation.saved) exchangeSaved(state, operation.saved);
    await restoreChatGoalOnUndo(conversationId, operation.goalBefore, state.messages);
    await letHeldTeamsGoOn(conversationId, operation.teamsBefore);
    FlowExecutor.conversationStates.set(conversationId, state);
  }

  if (restoresFiles(mode)) {
    const files = await bringBackFiles({ chat: conversationId, versions: operation.versions, calls: [operation.back!] }, { chat: conversationId });
    operation.undo = files.id;
    operation.held = heldOf(files);
  }

  operation.undoneAt = Date.now();
  state.updatedAt = Date.now();
  FlowExecutor.conversationStates.set(conversationId, state);
  await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
  return NextResponse.json({ filesLeft: namesOf(operation.held) });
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
  const context = await restoreContextOf(conversationId, state, messageId);
  if (!context) return NextResponse.json(refusal('message-gone', 'Message not found in conversation'), { status: 404 });
  const { head, tail, work } = context;
  const preview = await previewOf(conversationId, context);
  if (preview.previewId !== body.previewId) {
    return NextResponse.json(
      refusal('OPTIONS_CHANGED', 'The chat or its files changed after preview; refresh and review again'),
      { status: 409 },
    );
  }
  if (restoresFiles(mode) && preview.files.length === 0) {
    return NextResponse.json(refusal('files-not-restorable', 'No file changed after this message'), { status: 409 });
  }

  let files: Pick<RestoreOperation, 'since' | 'versions' | 'back' | 'held'> = {};
  if (restoresFiles(mode)) {
    const done = await bringBackFiles({ chat: conversationId, ...work }, { chat: conversationId });
    files = { ...work, back: done.id, held: heldOf(done) };
  }

  let saved: SavedBySteps | undefined;
  let goalBefore: 'active' | 'achieved' | undefined;
  let teamsBefore: string[] | undefined;
  let versionBefore: SharedState['versionOf'];
  if (restoresChat(mode)) {
    versionBefore = state.versionOf ? structuredClone(state.versionOf) : undefined;
    goalBefore = await holdChatGoalOnRevert(conversationId, head);
    teamsBefore = await holdTeams(conversationId, tail[0].timestamp);
    const before = await savedUpTo(conversationId, state, head);
    await rememberTakenOut(conversationId, tail);
    await appendAsOne(state, removeFromChat(state, head, tail));
    saved = exchangeSaved(state, before);
  }

  const operationId = body.operationId ?? crypto.randomUUID();
  const operation: RestoreOperation = {
    messageId,
    mode,
    ...files,
    ...(restoresChat(mode) ? { chatHead: endOf(head), chatTail: { first: messageId, messages: tail.length } } : {}),
    ...(saved ? { saved } : {}),
    ...(goalBefore ? { goalBefore } : {}),
    ...(teamsBefore?.length ? { teamsBefore } : {}),
    ...(versionBefore ? { versionBefore } : {}),
    createdAt: Date.now(),
  };
  state.revertOperations = { ...state.revertOperations, [operationId]: operation };
  state.updatedAt = Date.now();
  FlowExecutor.conversationStates.set(conversationId, state);
  await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
  return restored(operationId, operation);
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
    const operationId = body.operationId ?? '';
    const operation = state?.revertOperations?.[operationId];
    if (!state || !operation) return NextResponse.json({ error: 'Undo operation not found' }, { status: 404 });
    return refusedForMemoryAgent(request, state) ?? putFilesBackAgain(conversationId, state, operationId, operation, body.files);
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
