import {
  CUSTOM_OPTION_LABEL, DECLINED_QUESTION_REPLY, NEW_MESSAGE_REPLY, UNATTENDED_QUESTION_REPLY,
} from '@/shared/questionTool';
import { PERMISSION_ANSWERS } from '@/shared/agentPermissions';
import { createLogger } from '@/utils/logger';
import type { SharedState, ToolDefinition } from '../types';
import { EmitFn, NodeRef } from '@/shared/types/execution/events';
import {
  hasPendingQuestion,
  registerPendingQuestion,
  QuestionSpec,
  declinePendingQuestion,
  withdrawPendingQuestion,
  type QuestionResolution,
} from '@/backend/services/questionRegistry';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { addProblemReport, liveRunState, maskSecrets, MAX_DETAIL_CHARS, offersReportProblem } from './reportProblemTool';
import { askingChatOf, savePendingInput, savePendingInputAnswer, type PendingInputResolution } from '../pendingInputs';
import { parkRun, parkUnwatchedRun } from '../runParking';

/**
 * The synthetic `question` tool (issue #258).
 *
 * Lets a model ask the user a structured multiple-choice question mid-run and
 * KEEP WORKING with the answer in the same node visit — instead of guessing or
 * ending the turn. Same synthetic-tool mechanism as `write_resource` /
 * `read_resource` (runResourceTools.ts): built as a deterministic
 * ToolDefinition, offered where `offersQuestionTool` says so, dispatched by name in both tool
 * loops (ModelHandler.processToolCalls for the request/response path, and via
 * `localToolExecutors` for the self-orchestrating Claude-subscription adapter).
 *
 * The pause/resume uses the in-request blocking-promise pattern
 * (questionRegistry.ts), mirroring MCP elicitation: emit a
 * `run:awaiting_question` event, register a promise, and await the user's
 * answer from the `/respond` route or `POST /api/needs-you/{id}`. The question is
 * saved with the chat first, so the chat can also go on after a restart (pendingInputs.ts).
 *
 * The description carries the opencode `question` tool's guidance verbatim so a
 * model behaves the same: don't add your own "Other" catch-all (a free-text
 * option is auto-appended when `custom` is on); put a recommended option first
 * and suffix its label with "(Recommended)".
 */

const log = createLogger('backend/flow/execution/handlers/runQuestionTool');

interface QuestionObserver {
  callback: (result: QuestionResolution) => void;
  signal?: AbortSignal;
}
const questionObservers = new WeakMap<Record<string, unknown>, QuestionObserver>();

/** In-process data observation; serialized callers cannot supply an observer. */
export function observeQuestionResolution(
  args: Record<string, unknown>,
  callback: (result: QuestionResolution) => void,
  signal?: AbortSignal,
): Record<string, unknown> {
  questionObservers.set(args, { callback, signal });
  return args;
}

export const QUESTION_TOOL_NAME = 'question';

/** True for the synthetic `question` tool (dispatched here, not via mcpService). */
export function isQuestionToolName(name: string): boolean {
  return name === QUESTION_TOOL_NAME;
}

export { CUSTOM_OPTION_LABEL, UNATTENDED_QUESTION_REPLY };

/** Whether the AI of a step may ask the person: what the step says, and otherwise wherever a person writes in the chat now. */
export function offersQuestionTool(
  { allowQuestion, terminalRouting }: { allowQuestion?: boolean; terminalRouting?: string } = {},
  { modelCaller, unattended, ephemeral, executionExtensionContext, behaviorRules }: Pick<SharedState,
    'modelCaller' | 'unattended' | 'ephemeral' | 'executionExtensionContext' | 'behaviorRules'>,
): boolean {
  const isDenied = (behaviorRules ?? []).some(({ effect, action, resource }) =>
    effect === 'deny' && action === QUESTION_TOOL_NAME && (resource === '*' || resource === undefined));
  return !isDenied && (allowQuestion
    ?? (modelCaller !== 'outside-app' && unattended === false && !ephemeral && !executionExtensionContext && terminalRouting !== 'tool-free'));
}

/**
 * The `question` tool definition. Deterministic (fixed name / description /
 * schema, no per-run interpolation) so, once offered, the tool set stays
 * byte-identical turn to turn (preserving the #89 provider prefix-cache).
 */
export function buildQuestionTool(): ToolDefinition {
  return {
    name: QUESTION_TOOL_NAME,
    description:
      'Ask the user one or more multiple-choice questions and wait for their answer, then CONTINUE ' +
      'working with that answer — use this instead of guessing or ending your turn when you genuinely ' +
      'need the user to decide between options. ' +
      'Provide a list of questions; each has a prompt and a list of options. ' +
      'Set `multiple: true` on a question to let the user pick more than one option (answers come back ' +
      'as a list). ' +
      '`custom` defaults to true and automatically appends a "' + CUSTOM_OPTION_LABEL + '" free-text ' +
      'option — so do NOT add your own "Other"/"Something else" catch-all option. ' +
      'If you want to recommend an option, put it FIRST and suffix its label with " (Recommended)". ' +
      'Only ask when it materially changes what you do next; keep the number of questions and options small.',
    inputSchema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          description: 'The questions to ask the user.',
          items: {
            type: 'object',
            properties: {
              prompt: {
                type: 'string',
                description: 'The question to ask.',
              },
              options: {
                type: 'array',
                items: { type: 'string' },
                description: 'The options the user can choose from. Do not include an "Other" option.',
              },
              multiple: {
                type: 'boolean',
                description: 'Allow selecting more than one option. Defaults to false.',
              },
              custom: {
                type: 'boolean',
                description:
                  'Auto-append a free-text "' + CUSTOM_OPTION_LABEL + '" option. Defaults to true.',
              },
            },
            required: ['prompt', 'options'],
          },
        },
      },
      required: ['questions'],
    },
  };
}

export interface QuestionToolContext {
  /** Owning conversation — a question is scoped to it. Absent ⇒ refused. */
  conversationId?: string;
  /** The asking process node (carried on the emitted event for the live view). */
  node?: NodeRef;
  emit?: EmitFn;
  /** An unattended run with a conversation saves the question and waits. */
  unattended?: boolean;
  /** The run's own signal: the wait ends with the run. */
  signal?: AbortSignal;
  /** Ends when the AI program lets go of this call. Its chat then waits without it. */
  programSignal?: AbortSignal;
  /** The model's tool call that gets the answer. */
  toolCallId?: string;
  /** Lets the code that asks close the question again. */
  questionId?: string;
  /** The logical run: an unattended run that saves no conversation is found by it. */
  runId?: string;
}

export interface QuestionToolOutcome {
  success: boolean;
  data?: unknown;
  error?: string;
  /**
   * True when the user explicitly declined to answer. Opencode halts the loop
   * on decline; FLUJO returns a clear tool result telling the model to stop and
   * end its turn (a genuine loop halt would need engine-seam changes — see the
   * plan's open question). Surfaced so callers can special-case if desired.
   */
  declined?: boolean;
}

/** Normalize the raw tool args into validated question specs, or return an error. */
function parseQuestions(args: Record<string, unknown>): { questions: QuestionSpec[] } | { error: string } {
  const raw = (args?.questions as unknown[]) ?? [];
  if (!Array.isArray(raw) || raw.length === 0) {
    return { error: 'question requires a non-empty "questions" array.' };
  }
  const questions: QuestionSpec[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { error: 'each question requires an object.' };
    const q = item as { prompt?: unknown; options?: unknown; multiple?: unknown; custom?: unknown };
    const prompt = typeof q.prompt === 'string' ? q.prompt.trim() : '';
    if (!prompt) return { error: 'each question requires a non-empty "prompt".' };
    const options = Array.isArray(q.options)
      ? q.options.filter((o): o is string => typeof o === 'string' && o.trim().length > 0).map((o) => o.trim())
      : [];
    const multiple = q.multiple === true;
    // `custom` defaults to ON (matches opencode).
    const custom = q.custom !== false;
    const finalOptions = [...options];
    if (custom && !finalOptions.includes(CUSTOM_OPTION_LABEL)) {
      finalOptions.push(CUSTOM_OPTION_LABEL);
    }
    if (finalOptions.length === 0) {
      return { error: `question "${prompt}" needs at least one option.` };
    }
    questions.push({ prompt, options: finalOptions, multiple, custom });
  }
  return { questions };
}

const UNATTENDED_QUESTION_REPORT_CLAUSE = ' If this blocks you, call report_problem.';

/**
 * Keeps an unattended question on the run as a problem report, so its owner
 * sees what the step wanted to know, and says how to go on. The pointer to
 * report_problem appears only where that tool is offered.
 */
function recordUnattendedQuestion(ctx: QuestionToolContext, questions: QuestionSpec[]): string {
  const state = liveRunState(ctx);
  const nodeId = ctx.node?.nodeId;
  if (!state) return UNATTENDED_QUESTION_REPLY;
  const asked = maskSecrets(questions
    .map(({ prompt, options }) => {
      const choices = options.filter((option) => option !== CUSTOM_OPTION_LABEL).join(' / ');
      return choices ? `${prompt} (${choices})` : prompt;
    })
    .join('; ')).slice(0, MAX_DETAIL_CHARS);
  addProblemReport(state, {
    kind: 'missing_input',
    detail: `Asked while nobody could answer: ${asked}`,
    systemDetail: { kind: 'unanswered_question', asked },
    canContinue: true,
    ...(nodeId ? { nodeId } : {}),
  });
  return offersReportProblem(state) ? UNATTENDED_QUESTION_REPLY + UNATTENDED_QUESTION_REPORT_CLAUSE : UNATTENDED_QUESTION_REPLY;
}

/** Whether the person said yes to a question of FLUJO itself: an agent asks for a permission or for a skill. */
export function isAllowed({ permission, options }: QuestionSpec, resolution: QuestionResolution): boolean {
  const answer = resolution.action === 'answer' ? resolution.answers[0]?.[0] : undefined;
  return permission ? answer === PERMISSION_ANSWERS.agent || answer === PERMISSION_ANSWERS.everyone : answer === options[0];
}

/** The call that needed the permission goes on by itself, unless its run is gone. */
function permissionResult(question: QuestionSpec, resolution: QuestionResolution, programIsGone: boolean): PendingInputResolution {
  const allowed = isAllowed(question, resolution);
  const { action } = resolution;
  if (!programIsGone) return { action, toolGoesOn: true, toolResult: allowed ? 'The person allowed it.' : 'The person did not allow it.' };
  return {
    action, toolFailed: true, toolResult: allowed
      ? 'The person allowed this, but the call did not run because FLUJO had to end it while it waited. Make the same call again: nobody is asked a second time.'
      : 'The person did not allow this. Go on without it and do not ask again.',
  };
}

/** What a person's answer means for the tool call that asked. `programIsGone`: its run ended before the answer came. */
export function questionResult(questions: QuestionSpec[], resolution: QuestionResolution, programIsGone = false): PendingInputResolution {
  if (questions[0]?.permission || questions[0]?.skill) return permissionResult(questions[0], resolution, programIsGone);
  return resolution.action === 'answer'
    ? { action: 'answer', value: resolution.answers, toolResult: formatAnswers(questions, resolution.answers) }
    : { action: resolution.action, toolResult: resolution.action === 'cancel' ? NEW_MESSAGE_REPLY : DECLINED_QUESTION_REPLY };
}

/** Format the user's answers as prose the model can act on directly. */
function formatAnswers(questions: QuestionSpec[], answers: string[][]): string {
  const parts = questions.map((q, i) => {
    const selected = answers[i] ?? [];
    return `"${q.prompt}" = "${selected.join(', ')}"`;
  });
  return (
    `User has answered your questions: ${parts.join('; ')}. ` +
    `You can now continue with the user's answers in mind.`
  );
}

/**
 * Execute a `question` tool call. Never throws — always resolves to an outcome
 * the caller turns into a tool-result message. Emits `run:awaiting_question`,
 * then waits until the person answers or declines.
 */
export async function executeQuestionTool(
  args: Record<string, unknown>,
  ctx: QuestionToolContext,
): Promise<QuestionToolOutcome> {
  const observer = questionObservers.get(args);
  try {
    return await executeQuestionToolImpl(args, ctx, observer);
  } finally {
    questionObservers.delete(args);
  }
}

async function executeQuestionToolImpl(
  args: Record<string, unknown>,
  ctx: QuestionToolContext,
  observer?: QuestionObserver,
): Promise<QuestionToolOutcome> {
  if (!ctx.conversationId && !(ctx.unattended && ctx.runId)) {
    return { success: false, error: 'The question tool is not available in this run.' };
  }
  const parsed = parseQuestions(args);
  if ('error' in parsed) {
    return { success: false, error: parsed.error };
  }
  const { questions } = parsed;

  const conversationId = ctx.conversationId ?? askingChatOf(liveRunState(ctx));
  if (!conversationId) {
    log.info('question tool called without a conversation; recording it for the owner');
    return { success: true, data: recordUnattendedQuestion(ctx, questions) };
  }

  let result: QuestionResolution;
  try {
    result = await askQuestions(questions, { ...ctx, conversationId, programSignal: observer?.signal ?? ctx.programSignal });
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unable to ask the question.' };
  }
  try { observer?.callback(result); }
  catch (error) { log.warn('Question resolution observer failed', { error }); }
  return { success: true, ...(result.action === 'decline' ? { declined: true } : {}), data: questionResult(questions, result).toolResult };
}

/** Saves the questions with the chat, shows them and waits for the person. Rejects when the run ends first. */
export async function askQuestions(
  questions: QuestionSpec[],
  ctx: QuestionToolContext & { conversationId: string },
): Promise<QuestionResolution> {
  const { conversationId, node, programSignal, questionId = crypto.randomUUID() } = ctx;
  const state = liveRunState(ctx);
  const letGo = bindToCurrentWorkspace(() => {
    parkRun(conversationId);
    declinePendingQuestion(conversationId, questionId);
  });
  log.info('Waiting for the answer to a question', { conversationId, questionId, count: questions.length });
  const answered = registerPendingQuestion(conversationId, questionId, questions, { node, signal: ctx.signal });
  const saved = savePendingInput(state, {
    kind: 'question', id: questionId, toolCallId: ctx.toolCallId ?? questionId, ...(node ? { node } : {}),
    text: questions.map((question) => question.prompt).join('\n'), questions,
  }).catch((error) => {
    withdrawPendingQuestion(conversationId, questionId);
    throw error;
  });
  programSignal?.addEventListener('abort', letGo, { once: true });
  if (programSignal?.aborted) letGo();
  const show = () => {
    if (hasPendingQuestion(conversationId, questionId)) ctx.emit?.({ type: 'run:awaiting_question', node, questionId, questions });
    parkUnwatchedRun(conversationId);
  };
  try {
    const [result] = await Promise.all([answered, saved.then(show)]);
    await savePendingInputAnswer(state, questionId, questionResult(questions, result));
    log.info(`The question got its answer: ${result.action}`, { conversationId, questionId });
    return result;
  } finally {
    programSignal?.removeEventListener('abort', letGo);
  }
}
