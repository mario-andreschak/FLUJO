import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { SharedState } from '@/backend/execution/flow/types';
import { StorageKey } from '@/shared/types/storage';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { answerPendingApproval, listPendingToolCalls } from '@/backend/execution/flow/toolApprovalRegistry';
import { cancelToolCall } from '@/backend/execution/flow/toolCancelRegistry';
import { hasPendingElicitation, resolveConversationElicitation, validateElicitationResponse, InvalidElicitationResponseError } from '@/backend/services/mcp/elicitationRegistry';
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { hasPendingQuestion, resolvePendingQuestion, declinePendingQuestion, validateQuestionAnswers, InvalidQuestionAnswerError } from '@/backend/services/questionRegistry';
import { applyApprovalDecision, refusedHumanStepAnswer } from '@/backend/execution/flow/resumeAfterApproval';
import type { HumanAnswer } from '@/utils/shared/humanStep';
import { findDelegatedHumanTask } from '@/backend/execution/flow/humanTask';
import { answerHumanTask, continueAnsweredHumanTask } from '@/backend/services/humanTasks/answerHumanTask';
import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { ChatCompletionRequest } from '@/app/v1/chat/completions/requestParser';
import { flowService } from '@/backend/services/flow/index';
import { FlujoChatMessage } from '@/shared/types/chat';
import OpenAI from 'openai';
import {
  resumePersonaFlowDispatch,
  type PersonaFlowDispatchRecord,
} from '@/backend/services/enduringAgents/personaDispatcher';
import { requireApprovalOf } from '@/backend/execution/flow/toolApprovalGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { formatAnswers } from '@/backend/execution/flow/handlers/runQuestionTool';
import { persistPendingInputAnswer } from '@/backend/execution/flow/pendingInputStore';
import { settlePendingInput, type PendingFormInput, type PendingInputResolution, type PendingQuestionInput } from '@/backend/execution/flow/pendingInputState';

const log = createLogger('app/v1/chat/conversations/[conversationId]/respond/route');

async function personaResumeResponse(
  dispatch: PersonaFlowDispatchRecord,
  conversationId: string,
) {
  const state = await loadConversationState(conversationId);
  if (dispatch.state === 'error' || dispatch.state === 'cancelled') {
    return NextResponse.json({
      error: dispatch.error?.message ?? (dispatch.state === 'cancelled'
        ? 'Persona execution was cancelled.'
        : 'Persona execution failed.'),
      code: dispatch.error?.code ?? `persona_dispatch_${dispatch.state}`,
      dispatch_id: dispatch.id,
    }, { status: dispatch.state === 'cancelled' ? 409 : 500 });
  }
  if (state?.status === 'paused_debug') {
    return NextResponse.json({
      status: 'paused_debug',
      conversation_id: conversationId,
      debugState: state,
      dispatch_id: dispatch.id,
    });
  }
  return NextResponse.json({
    status: state?.status ?? dispatch.outcome?.status ?? dispatch.state,
    conversation_id: conversationId,
    pendingToolCalls: state?.pendingToolCalls,
    messages: state?.messages,
    updatedAt: state?.updatedAt,
    dispatch_id: dispatch.id,
  }, { status: dispatch.state === 'queued' || dispatch.state === 'running' ? 202 : 200 });
}

/**
 * Answers to an MCP elicitation: `submit` sends a filled form, `done` says the
 * person finished a link request, `decline` refuses, and `cancel` dismisses.
 */
const ELICITATION_ACTIONS = ['elicitation-submit', 'elicitation-done', 'elicitation-decline', 'elicitation-cancel'] as const;
type ElicitationAction = typeof ELICITATION_ACTIONS[number];
const isElicitationAction = (action: string): action is ElicitationAction =>
  (ELICITATION_ACTIONS as readonly string[]).includes(action);

type RespondRequestBody =
  | { action: 'approve' | 'reject'; toolCallId: string; human?: HumanAnswer }
  | { action: 'elicitation-submit'; elicitationId: string; content: Record<string, string | number | boolean | string[]> }
  | { action: 'elicitation-cancel' | 'elicitation-decline' | 'elicitation-done'; elicitationId: string }
  | { action: 'question-answer'; questionId: string; answers: string[][] }
  | { action: 'question-decline'; questionId: string }
  | { action: 'cancelToolCall'; toolCallId: string };

async function resumeDurablePendingInput(
  conversationId: string,
  inputId: string,
  resolution: PendingInputResolution,
) {
  return withConversationExecutionLock(conversationId, async () => {
    const sharedState = await loadConversationState(conversationId);
    if (!sharedState) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    const previous = sharedState.pendingInputAnswers?.find(answer => answer.inputId === inputId);
    if (previous) {
      return NextResponse.json({ status: sharedState.status, conversation_id: conversationId, answer: previous });
    }
    if (['completed', 'error', 'capped'].includes(sharedState.status ?? '')) {
      return NextResponse.json({ error: 'This conversation is no longer awaiting this input.' }, { status: 404 });
    }

    const applyAnswer = async () => {
      const answer = settlePendingInput(sharedState, inputId, resolution);
      if (!answer) return false;
      const alreadyRecorded = sharedState.messages.some(message =>
        message.role === 'tool' && message.tool_call_id === answer.input.toolCallId);
      const appended: FlujoChatMessage[] = alreadyRecorded ? [] : [{
        id: crypto.randomUUID(),
        role: 'tool',
        tool_call_id: answer.input.toolCallId,
        content: answer.toolResult,
        timestamp: Date.now(),
      }];
      sharedState.messages.push(...appended);
      sharedState.status = sharedState.pendingInputs?.length ? 'waiting' : 'running';
      FlowExecutor.conversationStates.set(conversationId, sharedState);
      await persistConversationState(`conversations/${conversationId}` as StorageKey, sharedState);
      if (appended.length) {
        await appendRawForState(sharedState, appended.map(message => ({ type: 'message', message })));
      }
      return true;
    };

    if (sharedState.personaAttribution) {
      const { personaId, activityId, behaviorRevisionId } = sharedState.personaAttribution;
      if (!activityId || !behaviorRevisionId) {
        return NextResponse.json({
          error: 'Persona conversation attribution is incomplete; refusing an unfenced resume.',
        }, { status: 409 });
      }
      const dispatch = await resumePersonaFlowDispatch({
        personaId,
        activityId,
        behaviorRevisionId,
        conversationId,
        reason: 'manual',
        flowInputPatch: {
          messages: sharedState.messages,
          requireApproval: requireApprovalOf(sharedState.requireApproval),
          debug: sharedState.debugMode ?? false,
          continueDebug: false,
          userTurn: false,
        },
        prepare: async ({ installExecutionAuthority }) => {
          installExecutionAuthority(sharedState);
          if (!await applyAnswer()) throw new Error(`Pending input with ID ${inputId} disappeared during resume.`);
          return sharedState.pendingInputs?.length ? 'yield' : 'resume';
        },
      });
      return personaResumeResponse(dispatch, conversationId);
    }

    if (!await applyAnswer()) {
      return NextResponse.json({ error: 'This input is no longer waiting.' }, { status: 404 });
    }
    if (sharedState.pendingInputs?.length) {
      return NextResponse.json({
        status: 'waiting',
        conversation_id: conversationId,
        pendingInputs: sharedState.pendingInputs,
      });
    }

    const flow = sharedState.flowSnapshot ?? await flowService.getFlow(sharedState.flowId);
    if (!flow) return NextResponse.json({ error: `Flow definition not found for ID ${sharedState.flowId}` }, { status: 500 });
    return processChatCompletion({
      model: `flow-${flow.name}`,
      messages: sharedState.messages,
    }, true, requireApprovalOf(sharedState.requireApproval), false, conversationId);
  });
}

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143): approving a pending
  // tool call executes a local command (RCE-equivalent), so this is the
  // highest-value cross-origin target under /v1/chat/conversations.
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  const requestId = `conv-respond-${Date.now()}`;
  log.info('Handling POST request for conversation response (Approve/Reject)', { requestId, conversationId });

  if (!conversationId) {
    log.warn('Missing conversationId parameter', { requestId });
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  let requestBody: RespondRequestBody;
  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    requestBody = jsonBody.value;
    if (!requestBody || typeof requestBody !== 'object' || Array.isArray(requestBody)) throw new Error('An action object is required');
    const validActions = ['approve', 'reject', ...ELICITATION_ACTIONS, 'question-answer', 'question-decline', 'cancelToolCall'];
    if (!requestBody.action || !validActions.includes(requestBody.action)) {
      throw new Error(`Invalid request body. action must be one of: ${validActions.join(', ')}`);
    }
    if ((requestBody.action === 'approve' || requestBody.action === 'reject' || requestBody.action === 'cancelToolCall') && !requestBody.toolCallId) {
      throw new Error('toolCallId is required for approve/reject/cancelToolCall actions');
    }
    if (isElicitationAction(requestBody.action) && !('elicitationId' in requestBody && requestBody.elicitationId)) {
      throw new Error('elicitationId is required for elicitation actions');
    }
    if ((requestBody.action === 'question-answer' || requestBody.action === 'question-decline') && !requestBody.questionId) {
      throw new Error('questionId is required for question actions');
    }
    const id = requestBody.action === 'question-answer' || requestBody.action === 'question-decline'
      ? requestBody.questionId
      : 'elicitationId' in requestBody ? requestBody.elicitationId : requestBody.toolCallId;
    if (typeof id !== 'string' || !id.trim() || id.length > 256) throw new Error('A valid input ID is required');
    if (requestBody.action === 'elicitation-submit' && (!requestBody.content
      || typeof requestBody.content !== 'object' || Array.isArray(requestBody.content))) throw new Error('Elicitation content must be an object');
    if ((requestBody.action === 'approve' || requestBody.action === 'reject') && requestBody.human !== undefined
      && (!requestBody.human || typeof requestBody.human !== 'object' || Array.isArray(requestBody.human))) {
      throw new Error('human must be an object with the digest and the answer');
    }
    if (requestBody.action === 'question-answer' && (!Array.isArray(requestBody.answers)
      || requestBody.answers.some(answer => !Array.isArray(answer) || answer.some(value => typeof value !== 'string')))) {
      throw new Error('Question answers must be arrays of strings');
    }
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.warn('Invalid request body', { requestId, error: error instanceof Error ? error.message : error });
    return NextResponse.json({ error: 'Invalid request body', details: error instanceof Error ? error.message : 'Unknown error' }, { status: 400 });
  }

  // Resolve the owning state before touching any process-local control
  // registry. Question/elicitation/approval resolution and tool cancellation
  // can steer a live Persona Activity even though they do not write the
  // snapshot themselves, so the trusted boundary must precede those effects.
  const responseState = await loadConversationState(conversationId);
  if (isPersonaOwnedConversationState(responseState)) {
    const notLoopback = assertLocalRequest(request, { strictLoopback: true });
    if (notLoopback) return notLoopback;
  }
  if (responseState?.personaArchived) {
    return NextResponse.json(
      { error: 'An anonymized Persona archive is read-only.' },
      { status: 409 },
    );
  }
  if (isPersonaOwnedConversationState(responseState) && !responseState?.personaAttribution) {
    return NextResponse.json({
      error: 'Persona conversation attribution is incomplete; refusing an unfenced response.',
    }, { status: 409 });
  }

  // --- Cancel ONE in-flight tool call (issue #357) ---
  // Aborts just that call's MCP request; the run stays alive and continues with
  // a cancelled tool result, so the transcript stays well-formed. Already
  // finished calls are a race-safe 200 no-op.
  if (requestBody.action === 'cancelToolCall') {
    const cancelled = cancelToolCall(conversationId, requestBody.toolCallId);
    log.info('Cancel single tool call requested', { requestId, conversationId, toolCallId: requestBody.toolCallId, cancelled });
    return NextResponse.json({ cancelled, conversation_id: conversationId });
  }

  // A finished run may briefly retain a mailbox until the external request
  // cancellation/timeout arrives. A late answer must not release its server.
  const inputId = 'questionId' in requestBody ? requestBody.questionId
    : 'elicitationId' in requestBody ? requestBody.elicitationId : undefined;
  const wasAnswered = inputId
    ? responseState?.pendingInputAnswers?.some(answer => answer.inputId === inputId)
    : false;
  if ((['question-answer', 'question-decline'].includes(requestBody.action) || isElicitationAction(requestBody.action))
    && !wasAnswered
    && ['completed', 'error', 'capped'].includes(responseState?.status ?? '')) {
    return NextResponse.json({ error: 'This conversation is no longer awaiting this input.' }, { status: 404 });
  }

  if ('elicitationId' in requestBody) {
    const { action, elicitationId } = requestBody;
    const previous = responseState?.pendingInputAnswers?.find(answer => answer.inputId === elicitationId);
    if (previous) return NextResponse.json({ status: responseState?.status, conversation_id: conversationId, answer: previous });
    const input = responseState?.pendingInputs?.find((item): item is PendingFormInput => item.id === elicitationId && item.kind === 'form');
    const rawAnswer: ElicitResult = action === 'elicitation-submit' ? { action: 'accept', content: requestBody.content }
      : action === 'elicitation-done' ? { action: 'accept' }
        : action === 'elicitation-decline' ? { action: 'decline' } : { action: 'cancel' };
    let answer = rawAnswer;
    try {
      if (input) {
        answer = input.mode === 'url'
          ? validateElicitationResponse({ conversationId, message: input.text, mode: 'url', url: input.url ?? '' }, rawAnswer)
          : validateElicitationResponse({ conversationId, message: input.text, mode: 'form', requestedSchema: input.requestedSchema ?? {} }, rawAnswer);
      }
    } catch (error) {
      if (error instanceof InvalidElicitationResponseError) return NextResponse.json({ error: error.message }, { status: 400 });
      throw error;
    }
    const resolution: PendingInputResolution = {
      action: answer.action,
      ...('content' in answer && answer.content !== undefined ? { value: answer.content } : {}),
      toolResult: JSON.stringify(answer),
      answeredAt: Date.now(),
    };
    if (input && !hasPendingElicitation(conversationId, elicitationId)) {
      return resumeDurablePendingInput(conversationId, elicitationId, resolution);
    }
    const completeLive = async () => {
      if (input) await persistPendingInputAnswer(conversationId, elicitationId, resolution);
      return resolveConversationElicitation(conversationId, elicitationId, answer);
    };
    try {
      const result = answer.action === 'accept' && isPersonaOwnedConversationState(responseState)
        ? await responseState?.executionAuthority?.commitWhileCurrent?.(completeLive)
        : await completeLive();
      if (!result) return NextResponse.json({ error: `No pending elicitation with ID ${elicitationId}` }, { status: 404 });
    } catch (error) {
      if (error instanceof InvalidElicitationResponseError) return NextResponse.json({ error: error.message }, { status: 400 });
      if (isPersonaOwnedConversationState(responseState)) {
        return NextResponse.json({ error: 'Persona execution authority expired before elicitation resolution.' }, { status: 409 });
      }
      throw error;
    }
    return NextResponse.json({ status: 'running', conversation_id: conversationId });
  }

  if (requestBody.action === 'question-answer' || requestBody.action === 'question-decline') {
    const { action, questionId } = requestBody;
    const previous = responseState?.pendingInputAnswers?.find(answer => answer.inputId === questionId);
    if (previous) return NextResponse.json({ status: responseState?.status, conversation_id: conversationId, answer: previous });
    const input = responseState?.pendingInputs?.find((item): item is PendingQuestionInput => item.id === questionId && item.kind === 'question');
    const answers = action === 'question-answer' ? requestBody.answers : undefined;
    try {
      if (input && answers) validateQuestionAnswers(input.questions, answers);
    } catch (error) {
      if (error instanceof InvalidQuestionAnswerError) return NextResponse.json({ error: error.message }, { status: 400 });
      throw error;
    }
    const resolution: PendingInputResolution = action === 'question-answer'
      ? {
          action: 'answer',
          value: answers,
          toolResult: formatAnswers(input?.questions ?? [], answers ?? []),
          answeredAt: Date.now(),
        }
      : {
          action: 'decline',
          toolResult: 'The user declined to answer your question. Do not ask again; stop and end your turn.',
          answeredAt: Date.now(),
        };
    if (input && !hasPendingQuestion(conversationId, questionId)) {
      return resumeDurablePendingInput(conversationId, questionId, resolution);
    }
    const completeLive = async () => {
      if (input) await persistPendingInputAnswer(conversationId, questionId, resolution);
      return action === 'question-answer'
        ? resolvePendingQuestion(conversationId, questionId, answers ?? [])
        : declinePendingQuestion(conversationId, questionId);
    };
    try {
      const resolved = action === 'question-answer' && isPersonaOwnedConversationState(responseState)
        ? await responseState?.executionAuthority?.commitWhileCurrent?.(completeLive)
        : await completeLive();
      if (!resolved) return NextResponse.json({ error: `No pending question with ID ${questionId}` }, { status: 404 });
    } catch (error) {
      if (error instanceof InvalidQuestionAnswerError) return NextResponse.json({ error: error.message }, { status: 400 });
      if (isPersonaOwnedConversationState(responseState)) {
        return NextResponse.json({ error: 'Persona execution authority expired before question resolution.' }, { status: 409 });
      }
      throw error;
    }
    return NextResponse.json({ status: 'running', conversation_id: conversationId });
  }

  const { action, toolCallId, human } = requestBody as { action: 'approve' | 'reject'; toolCallId: string; human?: HumanAnswer };
  const humanContext = { answer: human, channel: 'chat' as const };
  log.info(`Processing response action`, { requestId, conversationId, action, toolCallId });

  const previousApproval = responseState?.pendingInputAnswers?.find(answer => answer.inputId === toolCallId);
  if (previousApproval) {
    return NextResponse.json({ status: responseState?.status, conversation_id: conversationId, answer: previousApproval });
  }

  const liveApproval = listPendingToolCalls(conversationId).some(call => call.id === toolCallId);
  if (liveApproval) {
    if (!await answerPendingApproval(conversationId, toolCallId, action === 'approve')) {
      const saved = (await loadConversationState(conversationId))?.pendingInputAnswers
        ?.find(answer => answer.inputId === toolCallId);
      if (!saved) return NextResponse.json({ error: `Pending tool call with ID ${toolCallId} not found` }, { status: 404 });
    }
    const remaining = listPendingToolCalls(conversationId);
    log.info('Resolved in-request tool approval', { requestId, conversationId, action, toolCallId, remaining: remaining.length });
    return NextResponse.json(
      remaining.length > 0
        ? { status: 'waiting', conversation_id: conversationId, pendingToolCalls: remaining }
        : { status: 'running', conversation_id: conversationId }
    );
  }

  return withConversationExecutionLock(conversationId, async () => {
    try {
    const storageKey = `conversations/${conversationId}` as StorageKey;

    // 1. Re-load the authoritative state only after acquiring the same lease as
    // Persona anonymization. The earlier read guarded process-local registries;
    // it must not authorize this durable, side-effecting resume path.
    const sharedState: SharedState | undefined = await loadConversationState(conversationId);

    // 2. Validate state
    if (!sharedState) {
      log.warn(`Conversation state not found`, { requestId, conversationId });
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }
    const savedApproval = sharedState.pendingInputAnswers?.find(answer => answer.inputId === toolCallId);
    if (savedApproval) {
      return NextResponse.json({ status: sharedState.status, conversation_id: conversationId, answer: savedApproval });
    }
    if (isPersonaOwnedConversationState(sharedState)) {
      const notLoopback = assertLocalRequest(request, { strictLoopback: true });
      if (notLoopback) return notLoopback;
    }
    if (sharedState.personaArchived) {
      return NextResponse.json(
        { error: 'An anonymized Persona archive is read-only.' },
        { status: 409 },
      );
    }
    if (isPersonaOwnedConversationState(sharedState) && !sharedState.personaAttribution) {
      return NextResponse.json({
        error: 'Persona conversation attribution is incomplete; refusing an unfenced response.',
      }, { status: 409 });
    }

    if (!['waiting', 'awaiting_tool_approval'].includes(sharedState.status ?? '') || !sharedState.pendingToolCalls) {
      log.warn(`Conversation is not awaiting tool approval`, { requestId, conversationId, status: sharedState.status });
      return NextResponse.json({ error: 'Conversation is not awaiting tool approval' }, { status: 400 });
    }

    // A sub-flow's Human step that this run only shows: answer it where it was asked.
    const delegated = findDelegatedHumanTask(sharedState, { toolCallId });
    if (delegated) {
      const answered = await answerHumanTask({
        requestId: delegated.requestId, accept: action === 'approve', answer: human ?? {}, channel: 'chat',
        conversationId: delegated.conversationId, fromThisComputer: assertLocalRequest(request, { strictLoopback: true }) === null,
      });
      if (answered.kind === 'refused') {
        return NextResponse.json({ error: answered.error, fieldErrors: answered.fieldErrors }, { status: answered.status });
      }
      continueAnsweredHumanTask(answered);
      return NextResponse.json({ status: 'running', conversation_id: conversationId, receipt: answered.receipt }, { status: 202 });
    }

    // Persona-owned conversations are continuations of the Activity pinned in
    // persisted attribution. Apply the side-effecting decision only after the
    // dispatcher reacquires that exact Activity and supplies fresh authority.
    if (sharedState.personaAttribution) {
      const { personaId, activityId, behaviorRevisionId } = sharedState.personaAttribution;
      if (!activityId || !behaviorRevisionId) {
        return NextResponse.json({
          error: 'Persona conversation attribution is incomplete; refusing an unfenced resume.',
        }, { status: 409 });
      }
      if (!sharedState.pendingToolCalls.some((toolCall) => toolCall.id === toolCallId)) {
        return NextResponse.json({ error: `Pending tool call with ID ${toolCallId} not found` }, { status: 404 });
      }
      const refused = refusedHumanStepAnswer(sharedState, toolCallId, action, humanContext);
      if (refused) {
        return NextResponse.json({ error: refused.error, fieldErrors: refused.fieldErrors }, { status: refused.status });
      }
      // Approval decisions are intentionally limited to the persisted action and
      // target call. Persona resumes must not accept ambient policy overrides.
      const dispatch = await resumePersonaFlowDispatch({
        personaId,
        activityId,
        behaviorRevisionId,
        conversationId,
        reason: 'approval',
        flowInputPatch: {
          messages: sharedState.messages,
          requireApproval: requireApprovalOf(sharedState.requireApproval),
          debug: sharedState.debugMode ?? false,
          continueDebug: false,
          userTurn: false,
        },
        prepare: async ({ installExecutionAuthority }) => {
          installExecutionAuthority(sharedState);
          const decision = await applyApprovalDecision(
            sharedState,
            toolCallId,
            action,
            humanContext,
          );
          if (decision.outcome === 'tool_not_found') {
            throw new Error(`Pending tool call with ID ${toolCallId} disappeared during resume.`);
          }
          if (decision.outcome === 'human_refused') throw new Error(decision.error);
          settlePendingInput(sharedState, toolCallId, {
            action: action === 'approve' ? 'approve' : 'reject',
            toolResult: action,
            answeredAt: Date.now(),
          });
          sharedState.lastResponse = undefined;
          sharedState.lastError = undefined;
          sharedState.errorEventEmitted = false;
          FlowExecutor.conversationStates.set(conversationId, sharedState);
          await persistConversationState(storageKey, sharedState);
          await appendRawForState(
            sharedState,
            decision.appendedMessages.map((message) => ({ type: 'message', message })),
          );
          return sharedState.status === 'awaiting_tool_approval' ? 'yield' : 'resume';
        },
      });
      return personaResumeResponse(dispatch, conversationId);
    }

    // 3/4. Apply the decision (execute-or-reject the tool, drain the batch,
    // flip back to 'running' when done). Shared with the headless approval
    // inbox (POST /api/approvals/:id) via applyApprovalDecision so both paths
    // behave identically (issue #115).
    const decision = await applyApprovalDecision(sharedState, toolCallId, action, humanContext);
    if (decision.outcome === 'tool_not_found') {
      log.warn(`Pending tool call not found`, { requestId, conversationId, toolCallId });
      return NextResponse.json({ error: `Pending tool call with ID ${toolCallId} not found` }, { status: 404 });
    }
    if (decision.outcome === 'human_refused') {
      return NextResponse.json({ error: decision.error, fieldErrors: decision.fieldErrors }, { status: decision.status });
    }
    settlePendingInput(sharedState, toolCallId, {
      action: action === 'approve' ? 'approve' : 'reject',
      toolResult: action,
      answeredAt: Date.now(),
    });
    const appendedMessages: FlujoChatMessage[] = decision.appendedMessages;

    // 5. Save updated state
    sharedState.lastResponse = undefined; // Clear last response before potentially resuming
    // Issue #383: clear the stale error alongside lastResponse so a resumed
    // turn doesn't keep reporting the previous failure.
    sharedState.lastError = undefined;
    sharedState.errorEventEmitted = false;
    FlowExecutor.conversationStates.set(conversationId, sharedState); // Update memory map
    await persistConversationState(storageKey, sharedState); // Save to storage (trace stripped)
    // Fold this request's appended messages into the conversation log so the
    // projection reflects them even while the run stays paused for approval.
    await appendRawForState(sharedState, appendedMessages.map(m => ({ type: 'message', message: m })));
    log.info(`Saved updated state after processing tool response`, { requestId, conversationId, newStatus: sharedState.status });

    // 6a. Still awaiting approval for other tool calls in the same batch: just
    // report the remaining pending calls so the UI keeps prompting. No model
    // run yet — we resume only once every pending call has been handled.
    if (sharedState.status === 'awaiting_tool_approval') {
      log.info(`Still awaiting approval for remaining tool calls`, { requestId, conversationId, remaining: sharedState.pendingToolCalls?.length });
      return NextResponse.json({
        status: 'awaiting_tool_approval',
        conversation_id: conversationId,
        pendingToolCalls: sharedState.pendingToolCalls,
        messages: sharedState.messages,
        updatedAt: sharedState.updatedAt,
      });
    }

    // 6b. All pending calls handled → resume execution so the model is invoked
    // again with the tool results. The /respond route only appends the tool
    // result(s); without this the conversation would sit idle after approval
    // (the old polling that used to drive continuation was removed). Mirrors
    // the debug/continue route. The frontend already has the SSE stream open,
    // so live events flow; the returned response is the next natural stop point
    // (further approval, completion, debug pause, or error).
    // A Quick Chat or a helper runs a snapshot that is not in the saved agents (#1706).
    const flow = sharedState.flowSnapshot ?? await flowService.getFlow(sharedState.flowId);
    if (!flow) {
      log.error(`Flow definition not found for flowId ${sharedState.flowId}`, { requestId, conversationId });
      return NextResponse.json({ error: `Flow definition not found for ID ${sharedState.flowId}` }, { status: 500 });
    }

    const simulatedRequestData: ChatCompletionRequest = {
      model: `flow-${flow.name}`,
      messages: sharedState.messages,
    };

    log.info(`Resuming execution after tool response`, { requestId, conversationId });
    const response = await processChatCompletion(
      simulatedRequestData,
      true, // flujo
      // The conversation's saved setting decides later batches; missing is off (#1284).
      requireApprovalOf(sharedState.requireApproval),
      false, // flujodebug param ignored on resume (debugMode already in state)
      conversationId
    );

    return response;

    } catch (error) {

      if (error instanceof ConversationLogReadPressureError) throw error;
      log.error('Error processing tool response action', {
        requestId,
        conversationId,
        action,
        toolCallId,
        error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error
      });
      return NextResponse.json({ error: 'Internal server error processing tool response' }, { status: 500 });
    }
  });
}

export const POST = withWorkspaceRoute(POST_handler);
