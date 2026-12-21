import type { ChatMessage } from './chatApiContent';
import {
  collectHandoffToolCallIds,
  groupToolCallsByAnchor,
  type AnchoredToolCallGrouping,
} from './toolCallPairing';

export const DEFAULT_BUBBLE_HEIGHT_PX = 96;
export const MIN_WINDOW_BUBBLES = 60;
export const MAX_WINDOW_BUBBLES = 140;
export const EARLY_FETCH_BUBBLE_THRESHOLD = 28;
export const MESSAGE_LIST_GAP_PX = 10;

export type WindowPinMode =
  | { kind: 'tail' }
  | { kind: 'anchored'; anchorBubbleId: string; offsetBeforeAnchor: number };

export interface RenderableMessagesProjection {
  renderableMessages: ChatMessage[];
  bubbleIdByMessageId: Map<string, string>;
  indexByBubbleId: Map<string, number>;
  grouping: AnchoredToolCallGrouping<ChatMessage>;
  handoffResultToolCallIds: Set<string>;
}

function isHandoffResultBlob(message: ChatMessage): boolean {
  if (message.role !== 'tool' || typeof message.content !== 'string') return false;
  try {
    return JSON.parse(message.content)?.handoff === true;
  } catch {
    return false;
  }
}

/**
 * Projects raw persisted/streamed messages onto the exact ordered list of
 * rendered message bubbles and maps every raw message id (including hoisted
 * split tool calls and paired tool results) back to its owning bubble id.
 */
export function resolveRenderableMessages(messages: ChatMessage[]): RenderableMessagesProjection {
  const safeMessages = Array.isArray(messages) ? messages : [];
  const grouping = groupToolCallsByAnchor(safeMessages);
  const handoffResultToolCallIds = collectHandoffToolCallIds(safeMessages);

  const anchorByMemberId = new Map<string, string>();
  const anchorByToolCallId = new Map<string, string>();
  for (const group of grouping.groups) {
    for (const memberId of group.memberIds) {
      anchorByMemberId.set(memberId, group.anchorId);
    }
    const pairs = grouping.pairsByAnchorId.get(group.anchorId) ?? [];
    for (const pair of pairs) {
      if (pair.toolCall.id) {
        anchorByToolCallId.set(pair.toolCall.id, group.anchorId);
      }
    }
    const handoffs = grouping.handoffsByAnchorId.get(group.anchorId) ?? [];
    for (const handoff of handoffs) {
      if (handoff.id) {
        anchorByToolCallId.set(handoff.id, group.anchorId);
      }
    }
  }

  const renderableMessages: ChatMessage[] = [];
  const bubbleIdByMessageId = new Map<string, string>();
  const indexByBubbleId = new Map<string, number>();

  for (let i = 0; i < safeMessages.length; i += 1) {
    const message = safeMessages[i];
    const messageId = message.id || `msg-${i}`;

    if (message.role === 'tool') {
      const toolCallId = typeof message.tool_call_id === 'string' ? message.tool_call_id : undefined;
      if (
        isHandoffResultBlob(message)
        || (toolCallId !== undefined && handoffResultToolCallIds.has(toolCallId))
        || (toolCallId !== undefined && grouping.consumedToolCallIds.has(toolCallId))
      ) {
        const owner = toolCallId ? anchorByToolCallId.get(toolCallId) : undefined;
        if (owner) bubbleIdByMessageId.set(messageId, owner);
        continue;
      }
    }

    if (grouping.hoistedAssistantIds.has(message.id)) {
      const owner = anchorByMemberId.get(message.id);
      if (owner) bubbleIdByMessageId.set(messageId, owner);
      continue;
    }

    const bubbleIndex = renderableMessages.length;
    renderableMessages.push(message);
    indexByBubbleId.set(messageId, bubbleIndex);
    bubbleIdByMessageId.set(messageId, messageId);
  }

  return {
    renderableMessages,
    bubbleIdByMessageId,
    indexByBubbleId,
    grouping,
    handoffResultToolCallIds,
  };
}

/** Scales the mounted bubble budget with viewport height within safe DOM bounds. */
export function computeWindowSize(viewportHeightPx: number): number {
  if (!Number.isFinite(viewportHeightPx) || viewportHeightPx <= 0) {
    return 80;
  }
  const scaled = Math.ceil(viewportHeightPx / 48) * 5;
  return Math.max(MIN_WINDOW_BUBBLES, Math.min(MAX_WINDOW_BUBBLES, scaled));
}

export interface WindowRange {
  startIndex: number;
  endIndex: number;
}

/**
 * Resolves the active `[startIndex, endIndex)` slice from `WindowPinMode`.
 * Anchoring by bubble id keeps the window steady when older history prepends
 * at index 0 or live streaming appends at the tail, and heals automatically to
 * the tail if a revert/edit removes the anchor bubble.
 */
export function resolveWindowRange(
  totalBubbles: number,
  windowSize: number,
  pinMode: WindowPinMode,
  indexByBubbleId: ReadonlyMap<string, number>,
): WindowRange {
  if (totalBubbles <= 0) {
    return { startIndex: 0, endIndex: 0 };
  }
  const effectiveWindow = Math.max(1, Math.min(totalBubbles, windowSize));
  if (totalBubbles <= effectiveWindow || pinMode.kind === 'tail') {
    return {
      startIndex: Math.max(0, totalBubbles - effectiveWindow),
      endIndex: totalBubbles,
    };
  }

  const anchorIndex = indexByBubbleId.get(pinMode.anchorBubbleId);
  if (anchorIndex === undefined) {
    return {
      startIndex: Math.max(0, totalBubbles - effectiveWindow),
      endIndex: totalBubbles,
    };
  }

  const maxStart = Math.max(0, totalBubbles - effectiveWindow);
  const desiredStart = anchorIndex - Math.max(0, pinMode.offsetBeforeAnchor);
  const startIndex = Math.max(0, Math.min(maxStart, desiredStart));
  return {
    startIndex,
    endIndex: Math.min(totalBubbles, startIndex + effectiveWindow),
  };
}

export interface WindowSpacerLayout {
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  averageHeight: number;
}

export function computeAverageBubbleHeight(
  measuredHeights: ReadonlyMap<string, number>,
): number {
  if (measuredHeights.size === 0) return DEFAULT_BUBBLE_HEIGHT_PX;
  let sum = 0;
  let count = 0;
  for (const height of measuredHeights.values()) {
    if (Number.isFinite(height) && height > 0) {
      sum += height;
      count += 1;
    }
  }
  return count > 0 ? Math.max(32, Math.round(sum / count)) : DEFAULT_BUBBLE_HEIGHT_PX;
}

export function computeWindowSpacerHeights(
  renderableMessages: readonly ChatMessage[],
  startIndex: number,
  endIndex: number,
  measuredHeights: ReadonlyMap<string, number>,
): WindowSpacerLayout {
  const averageHeight = computeAverageBubbleHeight(measuredHeights);
  const total = renderableMessages.length;
  const clampedStart = Math.max(0, Math.min(total, startIndex));
  const clampedEnd = Math.max(clampedStart, Math.min(total, endIndex));

  let topSpacerHeight = 0;
  for (let i = 0; i < clampedStart; i += 1) {
    const id = renderableMessages[i].id || `msg-${i}`;
    topSpacerHeight += measuredHeights.get(id) ?? averageHeight;
  }

  let bottomSpacerHeight = 0;
  for (let i = clampedEnd; i < total; i += 1) {
    const id = renderableMessages[i].id || `msg-${i}`;
    bottomSpacerHeight += measuredHeights.get(id) ?? averageHeight;
  }

  return {
    topSpacerHeight: Math.round(topSpacerHeight),
    bottomSpacerHeight: Math.round(bottomSpacerHeight),
    averageHeight,
  };
}

/**
 * Finds the renderable bubble index corresponding to a vertical scroll offset
 * (used when the user drags the native scrollbar thumb directly across a large
 * spacer outside the currently mounted window).
 */
export function findBubbleIndexAtOffset(
  renderableMessages: readonly ChatMessage[],
  measuredHeights: ReadonlyMap<string, number>,
  averageHeight: number,
  targetOffsetPx: number,
): number {
  const total = renderableMessages.length;
  if (total <= 1 || targetOffsetPx <= 0) return 0;
  let cumulative = 0;
  for (let i = 0; i < total; i += 1) {
    const id = renderableMessages[i].id || `msg-${i}`;
    const height = measuredHeights.get(id) ?? averageHeight;
    if (cumulative + height > targetOffsetPx) {
      return i;
    }
    cumulative += height;
  }
  return total - 1;
}
