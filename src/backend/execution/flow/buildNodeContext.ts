import { isHandoffToolName } from '@/shared/utils/handoffNaming';
import OpenAI from 'openai';
import { FlujoChatMessage } from '@/shared/types/chat';
import { PROVENANCE_PREVIEW_LENGTH } from '@/shared/types/execution/modelInput';
import type { ModelInputSnapshot, ModelInputProvenanceEntry, WireStatus } from './types';
import { mediaDataUrl, type ModelMediaPart } from '@/shared/types/model/media';
import { requireFunctionToolCalls } from '@/shared/types/openai';
import { propertyOf } from '@/shared/utils/records';
import { answerEndingAt } from './conversationMessages';
import { latestFlujoLines } from './messageClock';
import { withFlujoLines } from '@/utils/shared/ownLines';
import { inShortTurns } from '@/utils/shortTurn';
import { toolResultModelText } from '@/shared/toolResultModelText';

/** True when this assistant turn is mid-action (made tool calls). */
function isToolCallTurn(
  m: FlujoChatMessage
): m is FlujoChatMessage & { role: 'assistant'; tool_calls: OpenAI.ChatCompletionMessageFunctionToolCall[] } {
  return m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
}

/**
 * The trailing agentic exchange for the CURRENT turn, if the conversation ends
 * in one. A node's tool loop appends `assistant(tool_calls)` then `tool` results
 * and re-enters until the model emits a plain assistant turn (which ends the
 * loop). So while a tool loop is in progress, the tail is a contiguous suffix of
 * `assistant(tool_calls)` / `tool` messages with no plain-final assistant among
 * them. Walk back from the end collecting those; stop at the first user/system
 * message or plain (final) assistant turn. Returns [] when the conversation is
 * settled (does not end in an unresolved tool exchange).
 */
function currentToolTail(messages: FlujoChatMessage[]): FlujoChatMessage[] {
  let i = messages.length - 1;
  for (; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'tool' || isToolCallTurn(m)) continue;
    break;
  }
  const tail = messages.slice(i + 1);
  // A bare tail with no tool-call turn (e.g. a stray trailing tool message) is
  // not a real in-flight exchange — don't resurrect it.
  return tail.some(isToolCallTurn) ? tail : [];
}

/**
 * Split off the run of MID-RUN STEERING messages at the very end of the history
 * (see FlujoChatMessage.injected). The run loop appends them after whatever the
 * node was doing, which would otherwise confuse two tail-sensitive computations:
 * `currentToolTail` walks back from the end and would see a plain user message,
 * concluding the node's in-flight tool exchange had settled — so a
 * `latest-message`/`isolated` node would lose its own tool loop from the wire
 * mid-loop, and `collapseNodeOutputs` would become free to fold that live
 * exchange away. Peeling the injected run first keeps both looking at the same
 * tail they saw before the injection; callers re-append the run at the end.
 */
function splitTrailingInjected(
  messages: FlujoChatMessage[],
): { base: FlujoChatMessage[]; injectedTail: FlujoChatMessage[] } {
  let i = messages.length;
  while (i > 0 && messages[i - 1].injected) i--;
  if (i === messages.length) return { base: messages, injectedTail: [] };
  return { base: messages.slice(0, i), injectedTail: messages.slice(i) };
}

/**
 * Narrow a node's assembled context (a leading system message + threaded
 * history, as produced by buildNodeContext) to just what the MODEL should see
 * for the given inputMode. This shapes only the WIRE view — the caller keeps the
 * full history for persistence — so it must be safe to recompute every tool-loop
 * iteration:
 *   - 'full-history' (default): unchanged.
 *   - 'latest-message': the leading system message(s), then the most recent
 *     EXCHANGE — the last user message and the last settled assistant response
 *     — plus any in-flight tool exchange for the current turn (so a tool-using
 *     node can continue its loop across re-entries). Turns in between (earlier
 *     nodes' outputs, settled tool exchanges) since the last user message are
 *     dropped. Falls back to the full list when there is no user message.
 *   - 'isolated': the leading system message(s), then `isolatedPrompt` as a
 *     single synthetic user message, then the current in-flight tool tail (so a
 *     tool-using isolated node can continue its loop across re-entries). The
 *     prior conversation is dropped. The synthetic user message is wire-only.
 *
 * MID-RUN STEERING: user messages flagged `injected` that trail the history are
 * ALWAYS appended to the wire, in every mode. A correction the user typed at the
 * running agent has to reach that agent — dropping it because the node happens
 * to be `isolated` would make steering silently do nothing, which is the exact
 * failure the feature exists to prevent.
 *
 * ADAPTER CAVEAT (issue #160): this narrowing is provider-agnostic, but what a
 * given provider does with the scoped wire differs. Request/response adapters
 * (OpenAI-compatible, and the native Anthropic/Gemini translators) deliver the
 * wire as distinct turns — prior `assistant.tool_calls` + `tool` results keep
 * their native shape, so `full-history` shows the model the whole conversation
 * with tool exchanges intact. SELF-ORCHESTRATING adapters (Claude subscription /
 * `claude-cli`) instead FLATTEN the wire into a single prompt: prior tool calls
 * and their results are rendered as TEXT (see claudeSubscriptionAdapter
 * .buildUserMessage), not native tool turns. `full-history` still shows the
 * model the whole conversation there — including prior tool work — but as
 * flattened text rather than replayable turns.
 */
export function scopeMessagesForInput(
  messages: FlujoChatMessage[],
  inputMode: 'full-history' | 'latest-message' | 'isolated' | undefined,
  isolatedPrompt?: string,
): FlujoChatMessage[] {
  if (!inputMode || inputMode === 'full-history') return messages;

  // Steering messages are re-appended verbatim at the end of every branch below.
  const { base: messages_, injectedTail } = splitTrailingInjected(messages);
  const system = messages_.filter((m) => m.role === 'system');
  const tail = currentToolTail(messages_);
  // Words that steer the step hold for all of its tool rounds, not only for the first.
  const { base: settled, injectedTail: steering } = splitTrailingInjected(messages_.slice(0, messages_.length - tail.length));

  if (inputMode === 'isolated') {
    const userMsg: FlujoChatMessage = {
      role: 'user',
      content: isolatedPrompt ?? '',
      // Wire-only: id/timestamp are stripped by toApiMessages, but keep the
      // shape valid.
      id: 'isolated-input',
      timestamp: 0,
      ...latestFlujoLines(messages_),
    };
    return [...system, userMsg, ...steering, ...tail, ...injectedTail];
  }

  // 'latest-message': the most recent EXCHANGE — the last user message and the
  // last settled assistant response — plus any in-flight tool tail for the
  // current turn. This is narrower than "everything from the last user message
  // onward": when several nodes have appended output since the last user turn
  // (e.g. an orchestrator → worker chain), only the LATEST assistant message
  // survives, not every one. The in-flight tool tail is peeled off first (it is
  // re-attached verbatim so a tool-using node can re-enter its loop), and the
  // last-assistant search skips mid-loop tool-call turns so no dangling
  // tool_calls survive without their results — a settled region always ends on a
  // plain/handoff turn, and a trailing handoff turn's prose still reaches the
  // model via the tail + stripHandoffPlumbing.
  let lastUserIdx = -1;
  for (let i = settled.length - 1; i >= 0; i--) {
    if (settled[i].role === 'user') { lastUserIdx = i; break; }
  }
  if (lastUserIdx === -1) return messages; // no user turn — keep everything
  let lastAnswer: FlujoChatMessage[] = [];
  for (let i = settled.length - 1; i > lastUserIdx; i--) {
    const m = settled[i];
    if (m.role === 'assistant' && !isToolCallTurn(m)) { lastAnswer = answerEndingAt(settled, i); break; }
  }
  return [
    ...system,
    settled[lastUserIdx],
    ...lastAnswer,
    ...steering,
    ...tail,
    ...injectedTail,
  ];
}

/** True when this tool-call turn contains a FLUJO handoff call — i.e. it is a
 *  node's TERMINAL routing turn (a plain turn would have ended the loop instead). */
function hasHandoffCall(
  m: FlujoChatMessage & { tool_calls: OpenAI.ChatCompletionMessageFunctionToolCall[] }
): boolean {
  return m.tool_calls.some((tc) => tc.type === 'function' && isHandoffToolName(tc.function.name));
}

/**
 * Collapse the SETTLED internal turns of nodes whose outputMode is
 * 'latest-message' (the output-side counterpart of scopeMessagesForInput):
 * their assistant(tool_calls) turns and the matching tool results are removed
 * from the wire view, leaving only their text responses. This is what lets a
 * tool-heavy step stop re-sending its whole tool exchange to every later
 * model call.
 *
 * Rules, in the same spirit as stripHandoffPlumbing:
 *   - WIRE view only — callers must keep the full history for persistence.
 *   - The current in-flight tool exchange (the unresolved trailing tail) is
 *     NEVER touched, so the node that is looping right now can continue even
 *     when it itself is collapsed.
 *   - Tool results are dropped by tool_call_id of a dropped call turn — never
 *     by processNodeId alone — so a legacy call turn without a processNodeId
 *     can't be left dangling.
 *   - A node that ends a visit by HANDOFF never emits a plain assistant turn
 *     (a plain turn would end its loop without handing off), so its final
 *     response is the prose ON the handoff turn. That prose survives as a
 *     text-only assistant turn — mirroring stripHandoffPlumbing, which treats
 *     the departing agent's summary as the receiving model's turn boundary.
 *   - OUTPUT GUARANTEE: a visit is collapsed only when some text of it
 *     survives (a plain assistant turn, or handoff prose). A visit that only
 *     made tool calls and handed off with no text keeps its tool exchange —
 *     collapsing it would erase the node's entire contribution and later
 *     steps would see nothing of its work.
 *   - A mid-loop assistant turn that mixes prose with REAL tool calls is
 *     still dropped whole (mid-action narration, not the final response;
 *     same treatment as sanitizeForSubflow).
 * Returns the input array unchanged (same reference) when nothing collapses.
 */
export function collapseNodeOutputs(
  messages: FlujoChatMessage[],
  collapsedNodeIds: ReadonlySet<string>,
): FlujoChatMessage[] {
  if (collapsedNodeIds.size === 0) return messages;

  // Peel trailing steering injections before locating the in-flight exchange,
  // so injecting a message can't make the live tool tail look settled (and thus
  // collapsible) while the node is still looping. Injected messages sit at
  // index >= settledEnd and pass through the copy loop untouched.
  const { base } = splitTrailingInjected(messages);
  const settledEnd = base.length - currentToolTail(base).length;

  // Segment the settled region into node "visits" — contiguous runs of
  // messages stamped with the same processNodeId (ModelHandler stamps every
  // agent-loop message) — and mark, per message, whether its visit keeps any
  // text after collapsing. Per-VISIT, not per-node: in a recurring chat flow
  // the same node runs once per user turn, and a later visit that produced no
  // text must be preserved even when an earlier visit did produce text.
  const visitKeepsText = new Array<boolean>(settledEnd).fill(false);
  for (let start = 0; start < settledEnd; ) {
    const nodeId = messages[start].processNodeId;
    let end = start;
    while (end < settledEnd && messages[end].processNodeId === nodeId) end++;
    let keepsText = false;
    if (nodeId) {
      for (let i = start; i < end; i++) {
        const m = messages[i];
        if (m.role !== 'assistant' || !hasTextContent(m)) continue;
        if (!isToolCallTurn(m) || hasHandoffCall(m)) {
          keepsText = true;
          break;
        }
      }
    }
    for (let i = start; i < end; i++) visitKeepsText[i] = keepsText;
    start = end;
  }

  const droppedCallIds = new Set<string>();
  const out: FlujoChatMessage[] = [];
  let changed = false;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (i < settledEnd) {
      if (
        isToolCallTurn(m) &&
        m.processNodeId &&
        collapsedNodeIds.has(m.processNodeId) &&
        visitKeepsText[i]
      ) {
        for (const tc of m.tool_calls) droppedCallIds.add(tc.id);
        changed = true;
        if (hasHandoffCall(m) && hasTextContent(m)) {
          // Terminal handoff turn with prose: keep the node's final response
          // as a plain assistant turn. Its call ids were dropped above, so
          // the matching tool results go with them and nothing dangles.
          const { tool_calls: _droppedCalls, ...rest } = m;
          out.push(rest as FlujoChatMessage);
        }
        continue;
      }
      if (m.role === 'tool' && m.tool_call_id && droppedCallIds.has(m.tool_call_id)) {
        changed = true;
        continue;
      }
    }
    out.push(m);
  }
  return changed ? out : messages;
}

// The synthetic user message the run loop used to append after a handoff to
// un-stall the receiving model. No longer produced; also stripped from the wire
// defensively (old conversations may still contain it).
const HANDOFF_CONTINUE_MESSAGE = 'The handoff was successful. Continue';

/**
 * Assemble a node's conversation history: drop any pre-existing system messages,
 * put the node's own system prompt first, keep every other message in order.
 *
 * This is the chokepoint for what becomes the node's threaded history (it is
 * written back to SharedState.messages by ProcessNode). It MUST be lossless
 * w.r.t. non-system messages — scoping what the *model* sees is a separate
 * concern handled at the provider boundary by stripHandoffPlumbing (see below),
 * so persisted history is never destroyed. See ~/.claude/plans/execution-core-v2.md.
 */
export function buildNodeContext(
  messages: FlujoChatMessage[],
  systemMessage: FlujoChatMessage,
): FlujoChatMessage[] {
  const nonSystem = messages.filter((m) => m.role !== 'system');
  return [systemMessage, ...nonSystem];
}

// Does this message carry any renderable text? (assistant content is a string
// in FLUJO; array-of-parts is handled defensively for OpenAI-shaped imports)
function hasTextContent(m: FlujoChatMessage): boolean {
  if (typeof m.content === 'string') return m.content.trim().length > 0;
  if (Array.isArray(m.content)) return (m.content as unknown[]).length > 0;
  return false;
}

const isContinueMessage = ({ role, content }: FlujoChatMessage): boolean =>
  role === 'user' && typeof content === 'string' && content.trim() === HANDOFF_CONTINUE_MESSAGE;

const mayBePlumbing = (message: FlujoChatMessage): boolean => isContinueMessage(message) || (message.role === 'assistant'
  && message.tool_calls?.some(call => call.type === 'function' && isHandoffToolName(call.function.name)) === true);

/**
 * Filter applied to the messages sent **to the model** (the wire view), NOT to
 * the threaded history. Removes FLUJO handoff *mechanics* so a node that was
 * handed off to sees a clean conversation ending on the real task instead of a
 * dangling `handoff_to_*` tool-call and a synthetic "Continue":
 *   - handoff tool calls are removed from their assistant turn — but the turn's
 *     TEXT is kept: the departing agent's own summary/answer is the receiving
 *     model's "previous turn is done" boundary, and dropping it makes models
 *     re-count earlier work (see plan §10.1a). The turn is dropped entirely
 *     only when it is pure routing (no text, no other tool calls),
 *   - each handoff call's tool result (matched by tool_call_id),
 *   - the synthetic "Continue" user message.
 *
 * Real (MCP) tool-call/result pairs and a node's own agent-loop history are
 * preserved — including real calls made in the same turn as a handoff.
 * System messages pass through. Never mutates the input messages.
 */
export function stripHandoffPlumbing(messages: FlujoChatMessage[], sourceIndexes?: number[]): FlujoChatMessage[] {
  if (!messages.some(mayBePlumbing)) {
    if (sourceIndexes) for (let index = 0; index < messages.length; index++) sourceIndexes.push(index);
    return messages.slice();
  }
  const refused = new Set(messages.filter((m) => m.role === 'tool' && m.refusedHandoff).map((m) => (m as { tool_call_id: string }).tool_call_id));
  const isRouting = (tc: { type: string; id: string; function?: { name: string } }) =>
    tc.type === 'function' && isHandoffToolName(tc.function!.name) && !refused.has(tc.id);
  const handoffToolCallIds = new Set<string>();
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (isRouting(tc)) handoffToolCallIds.add(tc.id);
      }
    }
  }

  const out: FlujoChatMessage[] = [];
  for (let sourceIndex = 0; sourceIndex < messages.length; sourceIndex++) {
    const m = messages[sourceIndex];
    if (isContinueMessage(m)) {
      continue;
    }
    if (m.role === 'tool' && m.tool_call_id && handoffToolCallIds.has(m.tool_call_id)) {
      continue;
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.some(isRouting)) {
      const realToolCalls = requireFunctionToolCalls(m.tool_calls).filter((tc) => !isRouting(tc));
      if (realToolCalls.length > 0) {
        out.push({ ...m, tool_calls: realToolCalls });
        sourceIndexes?.push(sourceIndex);
      } else if (hasTextContent(m)) {
        // Keep the agent's prose as a plain assistant turn (the turn boundary);
        // omit tool_calls entirely so no provider sees a dangling call.
        const { tool_calls: _dropped, ...rest } = m;
        out.push(rest as FlujoChatMessage);
        sourceIndexes?.push(sourceIndex);
      }
      // else: pure routing turn (no text, no real calls) — drop it.
      continue;
    }
    out.push(m);
    sourceIndexes?.push(sourceIndex);
  }
  return out;
}

/** OpenAI's user content parts plus the media parts FLUJO's adapters translate for their provider. */
type WireUserContentPart =
  | OpenAI.ChatCompletionContentPart
  | { type: 'audio_url'; audio_url: { url: string; mime_type?: string } }
  | { type: 'video_url'; video_url: { url: string; mime_type?: string } }
  | { type: 'file'; file: { file_data: string; filename?: string; mime_type?: string } };

const isTextPart = (part: WireUserContentPart): part is OpenAI.ChatCompletionContentPartText => part.type === 'text';

function mediaPartKey(part: WireUserContentPart): string {
  const nested = propertyOf(part, 'image_url') ?? propertyOf(part, 'audio_url')
    ?? propertyOf(part, 'video_url') ?? propertyOf(part, 'file');
  return `${part.type}|${JSON.stringify(nested ?? '')}`;
}

/**
 * Convert FLUJO's threaded messages into clean OpenAI-spec wire messages:
 * stripHandoffPlumbing (see above) plus removal of every FLUJO-internal
 * bookkeeping field (id, timestamp, disabled, processNodeId, depth, usage).
 *
 * Only `timestamp` used to be stripped here, so the internal fields went to
 * providers on every request. Most OpenAI-compatible endpoints ignore unknown
 * message fields, but strict backends (e.g. some upstreams behind router
 * services like Requesty) reject the whole request with a generic
 * "400 Bad Request". The wire payload must contain only what the OpenAI chat
 * spec defines.
 */
function mediaReferencePart(part: ModelMediaPart): WireUserContentPart | undefined {
  // Prefer the durable URI over the display URL. The latter is normally a
  // relative FLUJO HTTP route that a cloud provider cannot fetch; ModelHandler
  // resolves flujo:// references to private data URLs immediately before the
  // provider call.
  const url = part.resourceUri ?? mediaDataUrl(part);
  if (!url) return undefined;
  if (part.type === 'image') {
    return { type: 'image_url', image_url: { url } };
  }
  if (part.type === 'audio') {
    return {
      type: 'audio_url',
      audio_url: { url, ...(part.mimeType ? { mime_type: part.mimeType } : {}) },
    };
  }
  if (part.type === 'video') {
    return {
      type: 'video_url',
      video_url: { url, ...(part.mimeType ? { mime_type: part.mimeType } : {}) },
    };
  }
  return {
    type: 'file',
    file: {
      file_data: url,
      ...(part.name ? { filename: part.name } : {}),
      ...(part.mimeType ? { mime_type: part.mimeType } : {}),
    },
  };
}

/**
 * Describe generated media to the next model independently of whether that
 * model can consume the bytes. Same-host tools need the materialized path;
 * video/image-capable providers additionally receive the binary attachment
 * below. The run-resource URI is only model-facing when no host path could be
 * materialized and `read_resource` is genuinely required. An outside agent can
 * open neither: `withAddresses` is false for it.
 */
function mediaArtifactSummary(media: ModelMediaPart[], withAddresses: boolean): string {
  const lines = media.map((part, index) => {
    const label = part.name?.trim() || `${part.type} ${index + 1}`;
    const mime = part.mimeType ? ` (${part.mimeType})` : '';
    if (!withAddresses) return `- ${label}${mime}: attached media`;
    if (part.localPath) return `- ${label}${mime}: ${part.localPath}`;
    if (part.resourceUri) {
      return `- ${label}${mime}: ${part.resourceUri} (use read_resource to obtain a host-local path)`;
    }
    if (part.url && !part.url.startsWith('data:')) return `- ${label}${mime}: ${part.url}`;
    return `- ${label}${mime}: attached media`;
  });
  return ['[Available generated artifacts]', ...lines].join('\n');
}

export function userContentWithMedia(
  content: OpenAI.ChatCompletionUserMessageParam['content'],
  media: ModelMediaPart[],
  withAddresses: boolean,
): WireUserContentPart[] {
  const parts: WireUserContentPart[] = Array.isArray(content)
    ? content.map(part => ({ ...part }))
    : (content ? [{ type: 'text', text: content }] : []);
  const seen = new Set(parts.map(mediaPartKey));
  const artifactSummary = mediaArtifactSummary(media, withAddresses);
  const existingText = [...parts].reverse().filter(isTextPart).find(part => typeof part.text === 'string');
  const existingTextValue = existingText?.text;
  if (existingText && existingTextValue && !existingTextValue.includes(artifactSummary)) {
    existingText.text = `${existingTextValue}\n\n${artifactSummary}`;
  } else if (!existingText) {
    parts.push({ type: 'text', text: artifactSummary });
  }
  for (const item of media) {
    const reference = mediaReferencePart(item);
    if (!reference) continue;
    const key = mediaPartKey(reference);
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(reference);
  }
  return parts;
}

const toolMessageModelText = new WeakMap<FlujoChatMessage, { saved: string; text: string }>();

function modelTextOfToolMessage(message: FlujoChatMessage, saved: string): string {
  const cached = toolMessageModelText.get(message);
  if (cached?.saved === saved) return cached.text;
  const text = toolResultModelText(saved);
  toolMessageModelText.set(message, { saved, text });
  return text;
}

/**
 * Media reaches a model only through an INPUT channel.
 *
 * Neither the OpenAI chat spec nor any provider accepts binary parts inside a
 * `role:'tool'` message, so media produced by a TOOL (a screenshot, a rendered
 * chart, a decoded audio clip) has to be carried forward and re-emitted on the
 * next user turn — exactly the hop already performed for assistant-generated
 * media. Buffering both in one place keeps `(Model|MCP) -> conversation ->
 * (Model|MCP)` lossless: whatever any participant puts out as media gets back
 * in through the correct channel.
 *
 * Tool messages deliberately do NOT flush the buffer: a tool block sits between
 * an assistant turn and the next user turn, and injecting a user message in the
 * middle of it would orphan the pending tool_calls and 400 on every provider.
 * The buffer is flushed at the first message that legally CAN follow a tool
 * block — the next user turn (folded in) or the next assistant turn (a synthetic
 * user turn inserted just before it).
 *
 * Flushing at that fixed position, rather than at the end of the wire, is what
 * makes this idempotent: re-rendering the same history on a later turn puts the
 * media back in exactly the same slot, so the picture stays anchored to the tool
 * call that produced it and the prompt-cache prefix stays stable.
 * When requested, sourceMessageIndexes receives one input index per emitted
 * message, or undefined for an inserted media turn with no canonical message.
 * Tool messages carry the saved CallToolResult; the model reads its text.
 */
export function toApiMessages(
  messages: FlujoChatMessage[],
  preserveProviderMetadata = false,
  sourceMessageIndexes?: Array<number | undefined>,
  withMediaAddresses = true,
): OpenAI.ChatCompletionMessageParam[] {
  const out: OpenAI.ChatCompletionMessageParam[] = [];
  let pendingMedia: ModelMediaPart[] = [];
  // Track the actual projection: handoff turns can disappear and generated
  // media can insert a wire-only turn. Canonical positions are not wire positions.
  const push = (message: OpenAI.ChatCompletionMessageParam, sourceIndex?: number) => {
    out.push(message);
    sourceMessageIndexes?.push(sourceIndex);
  };

  /** Emit the buffered media as its own user turn (used before assistant turns). */
  const flushAsSyntheticUserTurn = (): void => {
    if (pendingMedia.length === 0) return;
    push({
      role: 'user',
      content: userContentWithMedia('[Media produced in the preceding turn]', pendingMedia, withMediaAddresses),
    } as OpenAI.ChatCompletionMessageParam);
    pendingMedia = [];
  };

  const strippedIndexes: number[] | undefined = sourceMessageIndexes ? [] : undefined;
  const stripped = stripHandoffPlumbing(messages, strippedIndexes);
  for (let index = 0; index < stripped.length; index++) {
    const message = stripped[index];
    const sourceIndex = strippedIndexes?.[index];
    const { id, timestamp, disabled, processNodeId, depth, usage, usageNotReported, discardedUsage, contextUsage, cutOff, noAnswer, toolsLeftOut, filesLeftOut, fleetRun, fleetText, injected, flujoNotice, missingApps, agentMessage, triggerEvent, goalTurn, media, providerMetadata, clock, timeZone, afterCutOff, workingFolder, folderThere, refusedHandoff, toolFailed, changedFiles, answerAgainFiles, executionOrigin, answeredBy, stepName, writtenBy, skills, standIn, outOfContext, contextSummary, written, meetingEvent, meetingTo, notForAll, ...wire } = message;
    const rest = preserveProviderMetadata && providerMetadata ? { ...wire, providerMetadata } : wire;
    if (rest.role === 'user') rest.content = withFlujoLines(rest.content, message);

    if (rest.role === 'tool') {
      // Tool-produced media (captureToolResult) rides on the tool message but
      // cannot stay there — buffer it until the tool block is over.
      if (media?.length) pendingMedia.push(...media);
      if (typeof rest.content === 'string') rest.content = modelTextOfToolMessage(message, rest.content);
      push(rest as OpenAI.ChatCompletionMessageParam, sourceIndex);
      continue;
    }

    if (rest.role === 'assistant') {
      // The tool block (if any) has ended: media owed to the model must be
      // delivered BEFORE the turn that reacts to it, or the model is answering
      // about something it cannot see.
      flushAsSyntheticUserTurn();
      if (Array.isArray(rest.content)) {
        const text = rest.content
          .filter((part): part is OpenAI.ChatCompletionContentPartText =>
            !!part && (part as { type?: string }).type === 'text'
          )
          .map(part => part.text)
          .join('');
        push({
          ...rest,
          content: text || null,
        } as OpenAI.ChatCompletionMessageParam, sourceIndex);
      } else {
        push(rest as OpenAI.ChatCompletionMessageParam, sourceIndex);
      }
      if (media?.length) pendingMedia.push(...media);
      continue;
    }

    if (rest.role === 'user' && pendingMedia.length > 0) {
      push({
        ...rest,
        content: userContentWithMedia(rest.content, pendingMedia, withMediaAddresses),
      } as OpenAI.ChatCompletionMessageParam, sourceIndex);
      pendingMedia = [];
      continue;
    }

    push(rest as OpenAI.ChatCompletionMessageParam, sourceIndex);
  }

  // A flow can hand an image/video-producing node directly to another model
  // before a new human turn exists, and a tool block is normally the LAST thing
  // on the wire before the model is asked to continue. Keep that media reachable
  // with a synthetic user turn; strict Chat Completions providers also require
  // user-last input.
  flushAsSyntheticUserTurn();

  return out;
}

// --- Debugger: explain how a conversation reaches the model (issue #153) ------

function contentPreview(m: FlujoChatMessage, max: number): string {
  if (typeof m.content === 'string') return m.content.slice(0, max);
  if (Array.isArray(m.content)) {
    try { return JSON.stringify(m.content).slice(0, max); } catch { return ''; }
  }
  return '';
}

function toolCallNamesOf(m: FlujoChatMessage): string[] | undefined {
  if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
    const names = m.tool_calls
      .map((tc) => (tc.type === 'function' ? tc.function.name : undefined))
      .filter((n): n is string => !!n);
    return names.length > 0 ? names : undefined;
  }
  return undefined;
}

const entriesOfFinishedMessages = new WeakMap<FlujoChatMessage, ModelInputProvenanceEntry>();

/** A finished message keeps its entry until its status changes, so a long chat is not described anew for every request. */
function provenanceOf(message: FlujoChatMessage, status: WireStatus, reason?: string): ModelInputProvenanceEntry {
  const known = entriesOfFinishedMessages.get(message);
  if (known?.status === status && known.reason === reason) return known;
  const entry: ModelInputProvenanceEntry = Object.freeze({
    id: message.id, role: message.role as string, status, preview: contentPreview(message, PROVENANCE_PREVIEW_LENGTH),
    toolCallNames: toolCallNamesOf(message), ...(reason === undefined ? {} : { reason }),
  });
  if (Object.isFrozen(message)) entriesOfFinishedMessages.set(message, entry);
  return entry;
}

/** Describes messages ahead in short turns, so nobody waits while a long chat is described for the first time. */
export function describeMessages(messages: readonly FlujoChatMessage[]): Promise<void> {
  return inShortTurns(messages, message => { provenanceOf(message, 'sent'); });
}

/** Whether a view has a message, asked in the order of the messages. Only a view in another order is looked through. */
function askedInOrder(view: readonly FlujoChatMessage[]): (id: string) => boolean {
  let at = 0;
  let ids: Set<string> | undefined;
  return id => {
    if (view[at]?.role === 'system') at += 1;
    if (view[at]?.id === id) {
      at += 1;
      return true;
    }
    ids ??= new Set(view.map(message => message.id));
    return ids.has(id);
  };
}

/**
 * Build a ModelInputSnapshot that explains, per message in the node's full
 * threaded history, whether (and why) it reaches the model — derived from the
 * SAME pipeline the runtime uses, so the explanation can never drift from
 * behaviour (issue #153).
 *
 * The `sent` set is exactly what stripHandoffPlumbing(scopedView) produces,
 * which (modulo internal-field stripping) is what toApiMessages sends to the
 * provider. A unit test asserts this equivalence so UI and behaviour stay locked.
 *
 * CAVEAT (issue #160): `sent` is faithful for request/response adapters. For
 * SELF-ORCHESTRATING adapters (Claude subscription / `claude-cli`) the wire is
 * additionally FLATTENED into one prompt after this point — prior tool calls/
 * results are rendered as text rather than native tool turns (see
 * claudeSubscriptionAdapter.buildUserMessage). So for those models this `sent`
 * set is an over-approximation of the NATIVE wire shape: every message shown is
 * conveyed to the model, but as flattened text, not as replayable tool turns.
 *
 * @param threaded    The node's full threaded history (buildNodeContext output).
 * @param foldedView  After collapseNodeOutputs (outputMode fold). == threaded when nothing folds.
 * @param scopedView  After scopeMessagesForInput (inputMode narrowing). == foldedView when full-history.
 * @param systemContent The resolved system text the node used (or null).
 * @param inputMode   The node's inputMode (for reason text).
 * @param leftOut     Messages of the chat that come before `threaded` and are not described one by one.
 */
export function deriveModelInputView(args: {
  threaded: FlujoChatMessage[];
  foldedView: FlujoChatMessage[];
  scopedView: FlujoChatMessage[];
  systemContent: string | null;
  inputMode?: 'full-history' | 'latest-message' | 'isolated';
  leftOut?: number;
}): ModelInputSnapshot {
  const { threaded, foldedView, scopedView, systemContent, inputMode, leftOut = 0 } = args;
  const isCovered = !inputMode || inputMode === 'full-history';

  // The exact final wire the model sees (before internal-field stripping, which
  // is display-irrelevant). This is the single source of truth for `sent`.
  const finalWire = stripHandoffPlumbing(scopedView);

  const [isInFolded, isInScoped, isSent] = [foldedView, scopedView, finalWire].map(askedInOrder);

  const provenance: ModelInputProvenanceEntry[] = [];
  let sent = 0, folded = 0, scopedOut = isCovered ? 0 : leftOut, handoffStripped = 0;

  for (const m of threaded) {
    if (m.role === 'system') {
      provenance.push(provenanceOf(m, 'system'));
    } else if (m.id && isSent(m.id)) {
      provenance.push(provenanceOf(m, 'sent'));
      sent++;
    } else if (m.id && isInScoped(m.id)) {
      // Survived fold + scope, removed at the provider boundary.
      provenance.push(provenanceOf(m, 'handoff-stripped',
        'Removed as FLUJO handoff plumbing (handoff tool-call / result, or synthetic "Continue").'));
      handoffStripped++;
    } else if (m.id && isInFolded(m.id)) {
      // Survived fold, dropped by inputMode narrowing.
      provenance.push(provenanceOf(m, 'scoped-out', `Outside this node's input scope (inputMode: ${inputMode ?? 'full-history'}).`));
      scopedOut++;
    } else {
      // Dropped by the outputMode fold of a 'latest-message' node.
      provenance.push(provenanceOf(m, 'folded', 'Settled tool exchange folded away (a node with outputMode: latest-message).'));
      folded++;
    }
  }

  return {
    systemMessage: systemContent != null ? { content: systemContent } : null,
    wireMessages: finalWire,
    provenance,
    counts: { threaded: threaded.length + leftOut, sent, folded, scopedOut, handoffStripped, ...(isCovered && leftOut ? { summarized: leftOut } : {}) },
    inputMode,
  };
}
