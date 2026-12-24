import { refusalText } from '@/backend/services/approvals/refusalText';
import { nativeDigest } from './nativeDigest';
export { nativeDigest } from './nativeDigest';
import type OpenAI from 'openai';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { DecodedTool, ToolIdentityService } from './toolNamespace';
import { assertToolIdentityFresh } from './toolNamespace';
import type { CompletionInput, LocalToolExecutors, NativeToolPort, NativeToolPortResult } from '@/backend/services/model/adapters/types';
import type { NativeInvocationReceipt } from './nativeToolJournal';
import { beginNativeTool, finishNativeTool, markNativeToolEffectMayHaveStarted, nativeToolFingerprint } from './nativeToolJournal';
import { applyPresetArguments } from '@/backend/utils/resolveDynamicReferences';
import { ownerScopeForRun } from '@/backend/services/mcp/ownerScope';
import { DEFAULT_TOOL_CALL_TIMEOUT_SECONDS } from '@/shared/types/mcp';
import { splitToolResultMedia } from '@/backend/services/runResources/toolResultMedia';
import { getRunResourceSettings } from '@/backend/services/runResources';
import { boundToolResult } from '@/backend/services/runResources/boundToolResult';
import { withBoundedToolText } from '@/backend/services/runResources/toolResultBound';
import { combineAbortSignals } from '../combineAbortSignals';
import { isNativeHandoffProtocol, type NativeHandoffProtocol } from './nativeHandoffProtocol';
import { assertNativeOriginalProcessHost, assertNativeOriginalExecutionContext, type NativeOriginalProcessHost } from './nativeOriginalHost';
import type { ExecutionExtensionContext } from '@/backend/execution/extensions';
import { NativeReadResourceError } from './nativeReadResourceError';

const ports = new WeakSet<object>();
const modelToolGates = new WeakMap<object, (context: ExecutionExtensionContext) => Promise<void>>();
const authorities = new WeakSet<object>();
const MAX_PORT_RESULT_BYTES = 1024 * 1024;
const MAX_TRANSCRIPT_BYTES = 64 * 1024;

export interface NativeBrokerAuthority {
  readonly leaseEpoch: string;
  readonly assertCurrent: () => Promise<void>;
}

/** A capability requires a live closure and cannot be reconstructed from JSON. */
export function createNativeBrokerAuthority(leaseEpoch: string, assertCurrent: () => Promise<void>): NativeBrokerAuthority {
  if (!leaseEpoch || typeof assertCurrent !== 'function') throw new Error('Native broker authority is incomplete.');
  const authority = Object.freeze({ leaseEpoch, assertCurrent });
  authorities.add(authority);
  return authority;
}

export function assertNativeBrokerAuthority(value: unknown): asserts value is NativeBrokerAuthority {
  if (!value || typeof value !== 'object' || !authorities.has(value)) {
    throw new Error('Native broker authority must be an in-process capability.');
  }
}

export function assertNativeToolPort(value: unknown): asserts value is NativeToolPort {
  if (!value || typeof value !== 'object' || !ports.has(value)) {
    throw new Error('Native tool port must be an origin-owned in-process capability.');
  }
}

/** Validate the actual Native bridge from its sealed Source-owned bindings.
 * Host tool maps deliberately do not cross the SDK boundary. */
export async function assertNativeToolPortModelTools(port: NativeToolPort, context: ExecutionExtensionContext): Promise<void> {
  assertNativeToolPort(port);
  const gate = modelToolGates.get(port);
  if (!gate) throw new Error('Native tool inventory lacks its trusted Source context.');
  await gate(context);
}

const isHandoff = (name: string) => name === 'handoff' || name.startsWith('handoff_to_');
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function nativeToolInventoryDigest(
  tools: OpenAI.ChatCompletionFunctionTool[],
  toolNameMap?: Record<string, DecodedTool>,
  localToolExecutors?: LocalToolExecutors,
  terminationProtocol?: NativeHandoffProtocol,
): string {
  if (terminationProtocol !== undefined && !isNativeHandoffProtocol(terminationProtocol)) {
    throw new Error('Unknown native termination protocol.');
  }
  const names = new Set<string>();
  const inventory = tools.filter(tool => tool.type === 'function').map(tool => {
    const name = tool.function.name;
    if (!name || names.has(name)) throw new Error('Native tool inventory has duplicate or empty names.');
    names.add(name);
    const decoded = toolNameMap?.[name];
    if (decoded && (decoded.clientGeneration === undefined || !decoded.schemaHash)) {
      throw new Error(`Native MCP tool ${name} lacks frozen client and schema identity.`);
    }
    const synthetic = Boolean(localToolExecutors?.[name]);
    const handoff = isHandoff(name);
    if (handoff && !isNativeHandoffProtocol(terminationProtocol)) {
      throw new Error('Native handoff requires a confirmed SDK termination protocol and is not admitted.');
    }
    if (Number(Boolean(decoded)) + Number(synthetic) + Number(handoff) !== 1) {
      throw new Error(`Native tool ${name} has no unique Worker-owned executor.`);
    }
    return {
      name, description: tool.function.description ?? '', inputSchema: tool.function.parameters,
      annotations: decoded?.annotations, binding: decoded,
      kind: decoded ? 'mcp' : handoff ? 'handoff' : 'synthetic',
    };
  });
  return nativeDigest(terminationProtocol ? { terminationProtocol, tools: inventory } : inventory);
}

type BrokerService = ToolIdentityService & Pick<typeof import('@/backend/services/mcp').mcpService, 'callTool'>;

export interface NativeBrokerInput {
  receipt: NativeInvocationReceipt;
  tools: OpenAI.ChatCompletionFunctionTool[];
  toolNameMap?: Record<string, DecodedTool>;
  localToolExecutors?: LocalToolExecutors;
  service: BrokerService;
  requestToolApproval?: CompletionInput['requestToolApproval'];
  beforeToolDispatch?: () => Promise<void>;
  afterToolDispatch?: () => Promise<void>;
  authorizePersonaCoreMcp?: (serverName: string, nodeId?: string) => Promise<void>;
  authority: NativeBrokerAuthority;
  signal: AbortSignal;
  terminationProtocol?: NativeHandoffProtocol;
  originalProcessHost?: NativeOriginalProcessHost;
  executionExtensionContext?: ExecutionExtensionContext;
  /** Context window (tokens) of the model on this attempt; sizes the tool result size limit (#1226). */
  contextWindow?: number;
  /** The step's own tool result size limit (#1226); moved results stay in the owner's conversation. */
  toolResults?: import('@/shared/toolResultLimit').StepToolResults;
}

/** Freeze exactly the tools on this provider attempt; retain executors only here. */
export function createNativeToolPort(input: NativeBrokerInput): NativeToolPort {
  assertNativeBrokerAuthority(input.authority);
  const executionContext = input.executionExtensionContext;
  if (executionContext) assertNativeOriginalExecutionContext(input.originalProcessHost, executionContext);
  if (input.terminationProtocol !== undefined) {
    if (!isNativeHandoffProtocol(input.terminationProtocol)) throw new Error('Unknown native termination protocol.');
    assertNativeOriginalProcessHost(input.originalProcessHost);
    if(input.originalProcessHost.terminationProtocol!==input.terminationProtocol)throw new Error('Native termination protocol differs from its Original host.');
  }
  const advertised = structuredClone(input.tools.filter(tool => tool.type === 'function').map(tool => ({
    name: tool.function.name,
    description: tool.function.description ?? '',
    inputSchema: tool.function.parameters as Record<string, unknown> | undefined,
    annotations: input.toolNameMap?.[tool.function.name]?.annotations,
  })));
  const bound = structuredClone(input.toolNameMap ?? {});
  const executors = Object.freeze({ ...input.localToolExecutors });
  const names = new Set<string>();
  const kinds = new Map<string, 'mcp' | 'synthetic' | 'handoff'>();
  for (const tool of advertised) {
    if (!tool.name || names.has(tool.name)) throw new Error('Native tool inventory has duplicate or empty names.');
    names.add(tool.name);
    const kindsForName = [Boolean(bound[tool.name]), Boolean(executors[tool.name]), isHandoff(tool.name)]
      .filter(Boolean).length;
    if (kindsForName !== 1) throw new Error(`Native tool ${tool.name} has no unique Worker-owned executor.`);
    if (bound[tool.name] && (bound[tool.name].clientGeneration === undefined || !bound[tool.name].schemaHash)) {
      throw new Error(`Native MCP tool ${tool.name} lacks frozen client and schema identity.`);
    }
    kinds.set(tool.name, bound[tool.name] ? 'mcp' : isHandoff(tool.name) ? 'handoff' : 'synthetic');
  }
  const inventoryDigest = nativeToolInventoryDigest(input.tools, bound, executors, input.terminationProtocol);
  if (inventoryDigest !== input.receipt.owner.inventoryDigest
    || input.authority.leaseEpoch !== input.receipt.owner.leaseEpoch) {
    throw new Error('Native tool inventory or lease differs from the durable invocation.');
  }
  deepFreeze(advertised);
  deepFreeze(bound);
  const controller = new AbortController();
  const pendingHandoffs = new Map<string, { entry: Awaited<ReturnType<typeof beginNativeTool>>['entry'];
    terminal: NativeToolPortResult }>();
  let handoffsConfirmed = false;
  const port: NativeToolPort = Object.freeze({
    invocationId: input.receipt.invocationId,
    inventoryDigest,
    advertised,
    cancel: () => controller.abort(),
    confirmHandoffTermination: async (toolInvocationIds: readonly string[]) => {
      if (handoffsConfirmed || !pendingHandoffs.size
        || nativeDigest([...pendingHandoffs.keys()]) !== nativeDigest(toolInvocationIds)) {
        throw new Error('Native handoff receipts are incomplete or changed.');
      }
      assertNativeOriginalProcessHost(input.originalProcessHost);
      input.signal.throwIfAborted();
      await input.authority.assertCurrent();
      await input.originalProcessHost.confirmHandoffTermination(input.receipt.invocationId, toolInvocationIds);
      for (const { entry, terminal } of pendingHandoffs.values()) {
        await finishNativeTool(entry, terminal, { assertCurrent: input.authority.assertCurrent, signal: input.signal });
      }
      input.signal.throwIfAborted();
      await input.authority.assertCurrent();
      handoffsConfirmed = true;
    },
    dispatch: async ({ toolInvocationId, name, args, signal }: Parameters<NativeToolPort['dispatch']>[0]): Promise<NativeToolPortResult> => {
      if (!names.has(name) || !args || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error('Native tool was not in the advertised inventory.');
      }
      // The SDK owns the callback object. Capture one JSON wire snapshot before
      // any journal or approval await and use it through the final effect.
      const argsJson = JSON.stringify(args);
      if (!argsJson) throw new Error('Native tool arguments must be a JSON object.');
      const oversized = Buffer.byteLength(argsJson, 'utf8') > 256 * 1024;
      const callArgs = oversized ? Object.freeze({}) : deepFreeze(JSON.parse(argsJson) as Record<string, unknown>);
      if (!callArgs || typeof callArgs !== 'object' || Array.isArray(callArgs)) {
        throw new Error('Native tool arguments must be a JSON object.');
      }
      // A rejected oversized request still owns its callback identity, without
      // persisting or forwarding those arguments. Separate its fingerprint
      // domain from executable calls so changed arguments cannot be replayed.
      const fingerprint = oversized
        ? nativeDigest(['oversized-native-tool-arguments', name, inventoryDigest, argsJson])
        : nativeToolFingerprint(name, callArgs, inventoryDigest);
      const { entry, fresh } = await beginNativeTool(input.receipt, toolInvocationId, fingerprint);
      const combined = combineAbortSignals(input.signal, controller.signal, signal)!;
      if (!fresh) {
        if (entry.state === 'terminal' && entry.result) {
          combined.throwIfAborted();
          await input.authority.assertCurrent();
          combined.throwIfAborted();
          return entry.result;
        }
        throw new Error('Native tool effect is unresolved; the original call cannot be replayed.');
      }
      const assertCurrent = async () => {
        combined.throwIfAborted();
        await input.authority.assertCurrent();
        await input.beforeToolDispatch?.();
        combined.throwIfAborted();
        await input.authority.assertCurrent();
        combined.throwIfAborted();
      };
      const kind = kinds.get(name)!;
      await assertCurrent();
      if (oversized) {
        const result: CallToolResult = { isError: true, content: [{ type: 'text', text:
          'Tool arguments exceed the 262144-byte limit. No tool was executed. Reduce the request size and try again with a new call.' }] };
        const terminal = { result, transcriptText: JSON.stringify(result), kind };
        await finishNativeTool(entry, terminal, { assertCurrent, signal: combined });
        await assertCurrent();
        return terminal;
      }
      const decision = await input.requestToolApproval?.({ id: toolInvocationId, name, offeredAs: name, args: callArgs });
      let result: CallToolResult;
      if (decision && !decision.approved) {
        result = { content: [{ type: 'text', text: refusalText(decision.said) }], isError: true };
      } else if (kind === 'handoff') {
        assertNativeOriginalProcessHost(input.originalProcessHost);
        if (!isNativeHandoffProtocol(input.terminationProtocol) || pendingHandoffs.size >= 32) {
          throw new Error('Native handoff termination capability is unavailable.');
        }
        await assertCurrent();
        await markNativeToolEffectMayHaveStarted(entry);
        await input.originalProcessHost.prepareHandoff(input.receipt.invocationId, toolInvocationId);
        result = { content: [{ type: 'text', text: 'Handoff requested. Routing awaits confirmed SDK process termination.' }] };
      } else if (kind === 'synthetic') {
        await assertCurrent();
        await markNativeToolEffectMayHaveStarted(entry);
        await assertCurrent();
        try {
          const output = await executors[name](callArgs, { signal: combined, toolCallId: toolInvocationId });
          result = { content: [{ type: 'text', text: JSON.stringify(output) }] };
        } catch (error) {
          // Only the trusted reader's returned application failure is handled.
          // Arbitrary executor errors still leave an unresolved effect marker.
          if (name !== 'read_resource' || !(error instanceof NativeReadResourceError)) throw error;
          result = { isError: true, content: [{ type: 'text', text: error.message }] };
        }
        await input.authority.assertCurrent();
        await input.afterToolDispatch?.();
      } else {
        const decoded = bound[name];
        const effectiveArgs = await applyPresetArguments(callArgs, decoded.presetArgs, decoded.context);
        await assertCurrent();
        await input.authorizePersonaCoreMcp?.(decoded.server, decoded.nodeId);
        const freshness = assertToolIdentityFresh(name, decoded, input.service);
        const exactIdentity = Boolean(input.service.getClient(decoded.server))
          && input.service.getClientGeneration(decoded.server) === decoded.clientGeneration
          && input.service.getToolSchemaHash(decoded.server, decoded.tool) === decoded.schemaHash;
        if (!freshness.ok || !exactIdentity) {
          result = { content: [{ type: 'text', text: freshness.ok ? 'Native tool identity changed after advertisement.' : freshness.reason }], isError: true };
        } else {
          await markNativeToolEffectMayHaveStarted(entry);
          await assertCurrent();
          const finalIdentity = Boolean(input.service.getClient(decoded.server))
            && input.service.getClientGeneration(decoded.server) === decoded.clientGeneration
            && input.service.getToolSchemaHash(decoded.server, decoded.tool) === decoded.schemaHash;
          combined.throwIfAborted();
          if (!finalIdentity) throw new Error('Native MCP identity changed at the effect boundary.');
          const called = await input.service.callTool(
            decoded.server, decoded.tool, effectiveArgs,
            decoded.timeout ?? DEFAULT_TOOL_CALL_TIMEOUT_SECONDS,
            undefined, decoded.nodeId, combined, 'model',
            ownerScopeForRun({ runId: input.receipt.owner.runId, conversationId: input.receipt.owner.conversationId }),
            { conversationId: input.receipt.owner.conversationId },
            executionContext,
          );
          await input.authority.assertCurrent();
          await input.afterToolDispatch?.();
          combined.throwIfAborted();
          // A transport failure or timeout cannot prove whether an effect ran.
          // Keep the durable effect-unknown marker and stop the original SDK.
          if (!called.success) throw new Error(`Native MCP effect is unresolved: ${called.error ?? 'Unknown error'}`);
          result = called.data as CallToolResult;
        }
      }
      const { mediaItems, textResult } = splitToolResultMedia(result);
      let transcriptText = JSON.stringify(textResult);
      const overTransport = () => Buffer.byteLength(transcriptText, 'utf8') > MAX_TRANSCRIPT_BYTES
        || Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_PORT_RESULT_BYTES;
      // A result over the fixed transport bound is stored once, by that bound
      // below; the user's limit (#1226) decides only for results under it.
      if (kind === 'mcp' && !overTransport()) {
        const settings = await getRunResourceSettings();
        const bounded = await boundToolResult({
          conversationId: input.receipt.owner.conversationId,
          toolCallId: toolInvocationId,
          server: bound[name].server, toolName: bound[name].tool,
          nodeId: bound[name].nodeId, content: transcriptText, settings,
          contextWindow: input.contextWindow, limit: input.toolResults?.limit,
        });
        if (bounded.spilled) {
          transcriptText = bounded.content;
          result = withBoundedToolText(result, mediaItems, transcriptText);
        }
      }
      // Configurable context bounds may be disabled. The broker's transport
      // boundary is fixed and never forwards an unbounded text/media payload.
      if (overTransport()) {
        // A returned response resolves the tool effect. Preserve that response
        // privately and bound its representation instead of turning a large
        // successful read/write into an unknown effect that kills the Original.
        const bounded = await boundToolResult({
          conversationId: input.receipt.owner.conversationId,
          toolCallId: toolInvocationId,
          server: kind === 'mcp' ? bound[name].server : undefined,
          toolName: kind === 'mcp' ? bound[name].tool : name,
          nodeId: kind === 'mcp' ? bound[name].nodeId : input.receipt.owner.nodeId,
          content: JSON.stringify(result),
          verbatim: true,
          settings: { ...await getRunResourceSettings(), toolResultMaxLines: 200 },
          // The transport's own fixed limit, not the step's. JSON control-character
          // escaping can expand a preview sixfold; leave room for that, the
          // resource URI and the enclosing result.
          limit: { mode: 'custom', maxBytes: 8 * 1024 },
        });
        result = {
          ...(result.isError === undefined ? {} : { isError: result.isError }),
          content: [{ type: 'text', text: 'The tool returned a response. Native output limits require this preview; do not repeat a mutating tool just to retrieve its output.\n' + bounded.content }],
        };
        transcriptText = JSON.stringify(result);
        if (Buffer.byteLength(transcriptText, 'utf8') > MAX_TRANSCRIPT_BYTES
          || Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_PORT_RESULT_BYTES) {
          throw new Error('Native tool preview exceeds the broker transport bound.');
        }
      }
      await input.authority.assertCurrent();
      const terminal = { result, transcriptText, kind };
      if (kind === 'handoff' && decision?.approved !== false) pendingHandoffs.set(toolInvocationId, { entry, terminal });
      else await finishNativeTool(entry, terminal);
      combined.throwIfAborted();
      await input.authority.assertCurrent();
      combined.throwIfAborted();
      return terminal;
    },
  });
  ports.add(port);
  if (executionContext) modelToolGates.set(port, async context => {
    if (context !== executionContext) throw new Error('Native tool inventory Source context changed.');
    assertNativeOriginalExecutionContext(input.originalProcessHost, context);
    input.signal.throwIfAborted();
    controller.signal.throwIfAborted();
    await input.authority.assertCurrent();
    const { assertExecutionModelTool } = await import('@/backend/execution/extensions');
    for (const tool of advertised) {
      await assertExecutionModelTool(context, tool.name, bound[tool.name]);
      input.signal.throwIfAborted();
      controller.signal.throwIfAborted();
    }
    await input.authority.assertCurrent();
    input.signal.throwIfAborted();
    controller.signal.throwIfAborted();
  });
  return port;
}
