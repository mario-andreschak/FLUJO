import { randomUUID } from 'node:crypto';
import OpenAI from 'openai';
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ToolHandler } from '@/backend/execution/flow/handlers/ToolHandler';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import type { ToolDefinition } from '@/backend/execution/flow/types';
import { Model, normalizeMaxTokens } from '@/shared/types/model';
import { isSelfOrchestratingAdapter, resolveModelAdapter } from '@/shared/types/model/provider';
import type { ModelTestAttempt } from '@/shared/types/model/response';
import { getCurrentWorkspace } from '@/utils/workspace';
import { RefusedError } from '@/shared/refusal';
import { getCompletionAdapter } from './adapters';
import { answerInTime } from './answerInTime';
import { FleetModelError } from './adapters/fleetModelError';
import { forgetReasoning } from './adapters/openaiResponsesAdapter';
import type { CompletionAdapter, CompletionInput } from './adapters/types';
import { runCallerToolCompletion } from './clientTools/directTurn';
import { cancelClientToolTurn } from './clientTools/clientToolTurns';

// Start with an MCP-shaped definition, then use the same schema preparation and
// adapter conversion as real flow tools. Nested/optional fields exercise more
// than a hand-written, parameter-less function would.
const inputSchema = z.object({
  requestId: z.string().uuid(),
  payload: z.object({ values: z.array(z.number().int()).min(1) }),
  note: z.string().optional(),
});
const server = 'flujo-model-test';
const originalName = 'verify_tool_round_trip';
const toolName = encodeToolName(server, originalName);
const definition: ToolDefinition = {
  name: toolName,
  originalName,
  server,
  description: 'Synthetic FLUJO diagnostic tool. Adds the supplied values and returns a receipt. Call once; it has no side effects.',
  inputSchema: z.toJSONSchema(inputSchema),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

/** The tool round trip of apps that call FLUJO failed, after the one in a chat passed. */
class AppToolPathError extends Error {
  constructor(readonly stage: string, cause: unknown) {
    super(`Tools an app sends to FLUJO (/v1/responses, /v1/messages) did not work: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = cause instanceof Error ? cause.name : 'Error';
  }
}

function argumentsOf(call: OpenAI.ChatCompletionMessageFunctionToolCall): Record<string, unknown> {
  try {
    return JSON.parse(call.function.arguments);
  } catch (cause) {
    throw new Error('The model called the FLUJO test tool, but what it filled in cannot be read.', { cause });
  }
}

function checkedInput(args: Record<string, unknown>): z.infer<typeof inputSchema> {
  const parsed = inputSchema.safeParse(args);
  if (parsed.success) return parsed.data;
  const fields = [...new Set(parsed.error.issues.map(issue => issue.path.join('.')))].filter(Boolean);
  throw new Error(`The model called the FLUJO test tool, but filled it in wrongly${fields.length ? `: ${fields.join(', ')}` : ''}.`, { cause: parsed.error });
}

/** The diagnostic tool's arguments and receipt for one round trip. */
function diagnosticTool() {
  const requestId = randomUUID();
  let receipt: string | undefined;
  let executionError: Error | undefined;
  const execute = (args: Record<string, unknown>): CallToolResult => {
    try {
      if (receipt) throw new Error('The diagnostic tool was called more than once.');
      const parsed = checkedInput(args);
      if (parsed.requestId !== requestId) throw new Error('The tool did not receive the requested requestId.');
      if (parsed.payload.values.length !== 2 || parsed.payload.values[0] !== 2 || parsed.payload.values[1] !== 3) {
        throw new Error('The tool did not receive the requested nested values [2, 3].');
      }
      receipt = `flujo-tool-${randomUUID()}`;
      return { content: [{ type: 'text', text: JSON.stringify({
        sum: parsed.payload.values.reduce((sum, value) => sum + value, 0),
        receipt,
      }) }] };
    } catch (error) {
      executionError = error instanceof Error ? error : new Error(String(error));
      throw executionError;
    }
  };
  const prompt: OpenAI.ChatCompletionMessageParam = {
    role: 'user',
    content: `Run the provided FLUJO diagnostic tool exactly once with requestId "${requestId}" and payload {"values":[2,3]}. After receiving its result, reply with only the receipt from that result. Do not invent a receipt or use any other tools.`,
  };
  return { requestId, prompt, execute, receipt: () => receipt, executionError: () => executionError };
}

/**
 * The tool round trip of an app that calls FLUJO: the tool is offered without
 * a way to run it in FLUJO, the call comes back, this test runs it as the app
 * would, and the same run must answer with the receipt.
 */
async function testAppToolRoundTrip(model: Model, apiKey: string, adapter: CompletionAdapter, signal?: AbortSignal): Promise<void> {
  let stage = 'call';
  const handedOut: string[] = [];
  try {
    const tool = diagnosticTool();
    const offered: OpenAI.ChatCompletionFunctionTool = { type: 'function', function: {
      name: originalName, description: definition.description, parameters: definition.inputSchema as Record<string, unknown>,
    } };
    const input: CompletionInput = { model, apiKey, messages: [tool.prompt], tools: [offered],
      maxTokens: normalizeMaxTokens(model.maxTokens), maxTurns: 3, directCompletion: true };
    const turn = { workspace: getCurrentWorkspace(), modelKey: `model-tool-test:${tool.requestId}`, adapter, hooks: {} };
    const first = (await answerInTime(signal, inTime => runCallerToolCompletion({ ...turn, input: { ...input, signal: inTime } }))).completion.choices?.[0]?.message;
    const calls = first?.tool_calls;
    handedOut.push(...(calls ?? []).map(call => call.id));
    if (!first || !calls?.length) throw new Error('The model answered with text without calling the tool.');
    if (calls.length !== 1) throw new Error('Expected exactly one diagnostic tool call.');
    const call = calls[0];
    if (call.type !== 'function' || call.function.name !== originalName || !call.id) {
      throw new Error('The model returned an unknown tool or an invalid tool-call ID.');
    }
    stage = 'execution';
    const output = tool.execute(argumentsOf(call));
    stage = 'result';
    const answer = (await answerInTime(signal, inTime => runCallerToolCompletion({ ...turn, input: { ...input, signal: inTime, messages: [
      tool.prompt, first,
      { role: 'tool', tool_call_id: call.id, content: output.content.map(part => (part.type === 'text' ? part.text : '')).join('') },
    ] } }))).completion.choices?.[0]?.message;
    if (answer?.tool_calls?.length || !answer?.content?.includes(tool.receipt()!)) {
      throw new Error('The model did not return the receipt from the tool result.');
    }
  } catch (error) {
    await cancelClientToolTurn(handedOut);
    throw new AppToolPathError(stage, error);
  }
}

/** Exercise schema conversion, tool dispatch, and consumption of the MCP result. */
export async function testModelToolConnection(model: Model, apiKey: string, signal?: AbortSignal): Promise<ModelTestAttempt> {
  const started = Date.now();
  let stage = 'schema';
  let conversationId: string | undefined;
  try {
    if (model.ownerCredentialBinding !== undefined) {
      throw new Error('Owner-bound models require an authorized model-step transport.');
    }
    const prepared = ToolHandler.prepareTools({ availableTools: [definition] });
    if (!prepared.success) throw new Error(prepared.error.message);

    const tool = diagnosticTool();
    const resolvedAdapter = resolveModelAdapter(model.provider, model.adapter);
    conversationId = resolvedAdapter === 'openai-responses' ? `model-tool-test-${tool.requestId}` : undefined;
    // The receipt is never present in the prompt or schema. A text-only answer
    // cannot pass: the model must receive the actual tool result to learn it.
    const execute = async (args: Record<string, unknown>): Promise<CallToolResult> => {
      stage = 'execution';
      return tool.execute(args);
    };
    const messages: OpenAI.ChatCompletionMessageParam[] = [tool.prompt];
    const input: CompletionInput = {
      model,
      apiKey,
      conversationId,
      messages,
      tools: prepared.value.tools,
      toolNameMap: { [toolName]: { server, tool: originalName, annotations: definition.annotations } },
      // Claude/Codex wrap this executor in their normal MCP tool bridge and
      // drive the tool loop themselves. HTTP adapters return calls to us below.
      localToolExecutors: { [toolName]: execute },
      maxTokens: normalizeMaxTokens(model.maxTokens),
      maxTurns: 3,
    };
    const adapter = getCompletionAdapter(model);
    stage = 'call';
    let { completion } = await answerInTime(signal, inTime => adapter.createCompletion({ ...input, signal: inTime }));
    let message = completion.choices?.[0]?.message;

    if (!isSelfOrchestratingAdapter(resolvedAdapter)) {
      const calls = message?.tool_calls;
      if (!message || !calls?.length) throw new Error('The model returned text without calling the FLUJO test tool.');
      if (calls.length !== 1) throw new Error('Expected exactly one diagnostic tool call.');
      const call = calls[0];
      if (call.type !== 'function' || call.function.name !== toolName || !call.id) {
        throw new Error('The model returned an unknown tool or an invalid tool-call ID.');
      }
      stage = 'arguments';
      const output = await execute(argumentsOf(call));
      stage = 'result';
      ({ completion } = await answerInTime(signal, inTime => adapter.createCompletion({
        ...input,
        signal: inTime,
        messages: [
          ...messages,
          message,
          { role: 'tool', tool_call_id: call.id, content: JSON.stringify(output) },
        ],
      })));
      message = completion.choices?.[0]?.message;
    }

    const executionError = tool.executionError();
    if (executionError) throw executionError;
    const receipt = tool.receipt();
    if (!receipt) throw new Error('The FLUJO test tool was never executed.');
    stage = 'result';
    if (message?.tool_calls?.length || !message?.content?.includes(receipt)) {
      throw new Error('The model did not return the receipt from the tool result.');
    }
    // A model that runs its own tool loop reaches an app's tools another way: check that way too.
    const ownLoop = isSelfOrchestratingAdapter(resolvedAdapter);
    if (ownLoop) await testAppToolRoundTrip(model, apiKey, adapter, signal);
    return {
      ok: true,
      durationMs: Date.now() - started,
      content: ownLoop
        ? 'FLUJO tool schema accepted, arguments validated, tool executed, and result received by the model, in a chat and for apps that call FLUJO.'
        : 'FLUJO tool schema accepted, arguments validated, tool executed, and result received by the model.',
      usage: completion.usage ? { ...completion.usage } : undefined,
    };
  } catch (error) {
    const reason = error instanceof AppToolPathError ? error.cause : error;
    return {
      ok: false,
      durationMs: Date.now() - started,
      error: {
        name: error instanceof Error ? error.name : undefined,
        message: error instanceof Error ? error.message : String(error),
        code: error instanceof AppToolPathError ? `tool_test_app_${error.stage}_failed` : `tool_test_${stage}_failed`,
        ...(reason instanceof FleetModelError ? { fleet: reason.text } : {}),
        ...(reason instanceof RefusedError ? { code: reason.code, values: reason.values } : {}),
      },
    };
  } finally {
    if (conversationId) forgetReasoning(conversationId);
  }
}
