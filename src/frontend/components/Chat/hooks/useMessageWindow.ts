"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage } from '../chatApiContent';
import { CHAT_BOTTOM_TOLERANCE } from './useChatScrollNav';
import { useKeyChange, useKeyedState } from './useKeyedState';
import { useLater } from '@/frontend/hooks/timing';
import { resolveScrollBehavior } from '@/frontend/hooks/scrollTarget';
import {
  EARLY_FETCH_BUBBLE_THRESHOLD,
  MESSAGE_LIST_GAP_PX,
  computeWindowSize,
  computeWindowSpacerHeights,
  findBubbleIndexAtOffset,
  resolveRenderableMessages,
  resolveWindowRange,
  type RenderableMessagesProjection,
  type WindowPinMode,
} from '../messageWindowModel';

const EMPTY_HEIGHT_MAP: ReadonlyMap<string, number> = new Map();
const HEIGHT_DIFF_THRESHOLD_PX = 4;
const ERROR_RETRY_COOLDOWN_MS = 1500;

export interface UseMessageWindowOptions {
  messages: ChatMessage[];
  conversationId?: string;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  hasEarlierMessages?: boolean;
  isLoadingEarlierMessages?: boolean;
  onLoadEarlierMessages?: () => void;
  anchorMessageId?: string | null;
  anchorRequestKey?: number;
  pinToTailKey?: number;
  pinToHeadKey?: number;
}

export interface UseMessageWindowResult {
  listRef: React.RefObject<HTMLDivElement | null>;
  projection: RenderableMessagesProjection;
  visibleMessages: ChatMessage[];
  startIndex: number;
  endIndex: number;
  totalBubbles: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  resolvedAnchorBubbleId: string | null;
}

function findScrollableAncestor(start: HTMLElement | null): HTMLElement | null {
  let current = start?.parentElement ?? null;
  while (current) {
    if (typeof window !== 'undefined') {
      const style = window.getComputedStyle(current);
      if (
        style.overflowY === 'auto'
        || style.overflowY === 'scroll'
        || style.overflowY === 'overlay'
      ) {
        return current;
      }
    }
    if (current.scrollHeight > current.clientHeight + 1) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function listBubbleElements(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>('[data-ask-flujo-message-id]'));
}

function findBubbleElement(root: HTMLElement | null, bubbleId: string): HTMLElement | null {
  const elements = listBubbleElements(root);
  for (const el of elements) {
    if (el.getAttribute('data-ask-flujo-message-id') === bubbleId) {
      return el;
    }
  }
  return null;
}

function captureViewportAnchor(
  scroller: HTMLElement | null,
  listEl: HTMLElement | null,
): { bubbleId: string; viewportTopOffset: number } | null {
  if (!scroller || !listEl) return null;
  const elements = listBubbleElements(listEl);
  if (elements.length === 0) return null;

  const scrollerRect = scroller.getBoundingClientRect();
  const firstRect = elements[0].getBoundingClientRect();
  const lastRect = elements[elements.length - 1].getBoundingClientRect();
  const hasDistinctRects =
    elements.length > 1
      ? firstRect.top !== lastRect.top || firstRect.height > 0
      : firstRect.height > 0;
  if (!hasDistinctRects) return null;

  const scrollerBottom = scrollerRect.top + (scroller.clientHeight || scrollerRect.height || 0);
  for (const el of elements) {
    const id = el.getAttribute('data-ask-flujo-message-id');
    if (!id) continue;
    const rect = el.getBoundingClientRect();
    const bottom = rect.height > 0 ? rect.bottom : rect.top + 1;
    if (bottom > scrollerRect.top + 2 && (scrollerBottom <= scrollerRect.top || rect.top < scrollerBottom)) {
      return { bubbleId: id, viewportTopOffset: rect.top - scrollerRect.top };
    }
  }

  const fallbackId = elements[0].getAttribute('data-ask-flujo-message-id');
  return fallbackId
    ? { bubbleId: fallbackId, viewportTopOffset: firstRect.top - scrollerRect.top }
    : null;
}

export function useMessageWindow({
  messages,
  conversationId,
  scrollContainerRef,
  hasEarlierMessages = false,
  isLoadingEarlierMessages = false,
  onLoadEarlierMessages,
  anchorMessageId,
  anchorRequestKey = 0,
  pinToTailKey = 0,
  pinToHeadKey = 0,
}: UseMessageWindowOptions): UseMessageWindowResult {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [viewportHeight, setViewportHeight] = useState<number>(800);
  const [pinMode, setPinMode] = useKeyedState<WindowPinMode>(conversationId, { kind: 'tail' });
  const [measuredHeights, setMeasuredHeights] = useKeyedState<ReadonlyMap<string, number>>(
    conversationId,
    EMPTY_HEIGHT_MAP,
  );

  const projection = useMemo(() => resolveRenderableMessages(messages), [messages]);
  const { renderableMessages, bubbleIdByMessageId, indexByBubbleId } = projection;
  const totalBubbles = renderableMessages.length;
  const windowSize = useMemo(() => computeWindowSize(viewportHeight), [viewportHeight]);

  const resolvedAnchorBubbleId = anchorMessageId
    ? (bubbleIdByMessageId.get(anchorMessageId) ?? anchorMessageId)
    : null;
  const anchorTargetReady = Boolean(
    resolvedAnchorBubbleId && indexByBubbleId.has(resolvedAnchorBubbleId),
  );
  const activeJumpToken = anchorTargetReady && resolvedAnchorBubbleId
    ? `${conversationId ?? ''}\u0000${resolvedAnchorBubbleId}\u0000${anchorRequestKey}`
    : null;
  const [committedJumpToken, setCommittedJumpToken] = useKeyedState<string | null>(
    conversationId,
    null,
  );
  if (activeJumpToken !== null && committedJumpToken !== activeJumpToken && resolvedAnchorBubbleId) {
    setCommittedJumpToken(activeJumpToken);
    setPinMode({
      kind: 'anchored',
      anchorBubbleId: resolvedAnchorBubbleId,
      offsetBeforeAnchor: Math.floor(windowSize / 2),
    });
  }

  useKeyChange(pinToTailKey, () => {
    if (pinToTailKey > 0) {
      setPinMode({ kind: 'tail' });
    }
  });

  const firstRenderableId = renderableMessages[0]?.id;
  useKeyChange(pinToHeadKey, () => {
    if (pinToHeadKey > 0 && firstRenderableId) {
      setPinMode({
        kind: 'anchored',
        anchorBubbleId: firstRenderableId,
        offsetBeforeAnchor: 0,
      });
    }
  });

  const { startIndex, endIndex } = useMemo(
    () => resolveWindowRange(totalBubbles, windowSize, pinMode, indexByBubbleId),
    [totalBubbles, windowSize, pinMode, indexByBubbleId],
  );

  const visibleMessages = useMemo(
    () => (
      startIndex === 0 && endIndex === totalBubbles
        ? renderableMessages
        : renderableMessages.slice(startIndex, endIndex)
    ),
    [renderableMessages, startIndex, endIndex, totalBubbles],
  );

  const { topSpacerHeight, bottomSpacerHeight, averageHeight } = useMemo(
    () => computeWindowSpacerHeights(renderableMessages, startIndex, endIndex, measuredHeights),
    [renderableMessages, startIndex, endIndex, measuredHeights],
  );

  const viewportAnchorRef = useRef<{ bubbleId: string; viewportTopOffset: number } | null>(null);
  const suppressAnchorRestoreRef = useRef(false);
  const lastHandledJumpTokenRef = useRef<string | null>(null);
  const lastPinToTailRef = useRef(pinToTailKey);
  const lastPinToHeadRef = useRef(pinToHeadKey);
  const pendingHeightsRef = useRef<Map<string, number>>(new Map());
  const prevLayoutRef = useRef<{
    conversationId: string | undefined;
    startIndex: number;
    endIndex: number;
    totalBubbles: number;
    firstBubbleId: string | undefined;
    topSpacerHeight: number;
  }>({
    conversationId,
    startIndex,
    endIndex,
    totalBubbles,
    firstBubbleId: visibleMessages[0]?.id,
    topSpacerHeight,
  });

  const latestWindowRef = useRef({
    renderableMessages,
    indexByBubbleId,
    measuredHeights,
    averageHeight,
    totalBubbles,
    windowSize,
    startIndex,
    endIndex,
    topSpacerHeight,
    pinMode,
    hasEarlierMessages,
    isLoadingEarlierMessages,
    onLoadEarlierMessages,
  });

  const lastAutoFetchTokenRef = useRef<string | null>(null);
  const lastAutoFetchAtRef = useRef<number>(0);

  const resolveScroller = useCallback((): HTMLElement | null => (
    scrollContainerRef?.current ?? findScrollableAncestor(listRef.current)
  ), [scrollContainerRef]);

  const flushHeightsLater = useLater();
  const scheduleHeightFlush = useCallback(() => {
    flushHeightsLater(() => {
      const pending = pendingHeightsRef.current;
      if (pending.size === 0) return;
      setMeasuredHeights((current) => {
        let next: Map<string, number> | null = null;
        for (const [id, height] of pending.entries()) {
          const prev = current.get(id);
          if (prev === undefined || Math.abs(prev - height) >= HEIGHT_DIFF_THRESHOLD_PX) {
            if (!next) next = new Map(current);
            next.set(id, height);
          }
        }
        pending.clear();
        return next ?? current;
      });
    }, 'frame');
  }, [flushHeightsLater, setMeasuredHeights]);

  const recordMountedBubbleHeights = useCallback((listEl: HTMLElement | null) => {
    if (!listEl) return;
    const elements = listBubbleElements(listEl);
    let queued = false;
    for (const el of elements) {
      const id = el.getAttribute('data-ask-flujo-message-id');
      if (!id) continue;
      const rawHeight = el.getBoundingClientRect().height || el.offsetHeight;
      if (rawHeight > 0) {
        pendingHeightsRef.current.set(id, Math.round(rawHeight + MESSAGE_LIST_GAP_PX));
        queued = true;
      }
    }
    if (queued) scheduleHeightFlush();
  }, [scheduleHeightFlush]);

  useLayoutEffect(() => {
    latestWindowRef.current = {
      renderableMessages,
      indexByBubbleId,
      measuredHeights,
      averageHeight,
      totalBubbles,
      windowSize,
      startIndex,
      endIndex,
      topSpacerHeight,
      pinMode,
      hasEarlierMessages,
      isLoadingEarlierMessages,
      onLoadEarlierMessages,
    };

    const listEl = listRef.current;
    const scroller = resolveScroller();
    const firstBubbleId = visibleMessages[0]?.id;
    const prev = prevLayoutRef.current;

    const notifySyntheticScrollIfZeroLayout = (previousTop: number) => {
      if (!scroller || scroller.scrollTop === previousTop) return;
      const sampleEl = listBubbleElements(listEl)[0];
      if (!sampleEl || sampleEl.getBoundingClientRect().height === 0) {
        scroller.dispatchEvent(new Event('scroll'));
      }
    };

    if (prev.conversationId !== conversationId) {
      viewportAnchorRef.current = null;
      suppressAnchorRestoreRef.current = false;
      pendingHeightsRef.current.clear();
      lastAutoFetchTokenRef.current = null;
      lastAutoFetchAtRef.current = 0;
      lastHandledJumpTokenRef.current = null;
    }

    const tailRequested = lastPinToTailRef.current !== pinToTailKey;
    const headRequested = lastPinToHeadRef.current !== pinToHeadKey;
    const jumpRequested = Boolean(
      committedJumpToken
      && lastHandledJumpTokenRef.current !== committedJumpToken
      && resolvedAnchorBubbleId,
    );

    if (tailRequested) {
      lastPinToTailRef.current = pinToTailKey;
      suppressAnchorRestoreRef.current = false;
      viewportAnchorRef.current = null;
      if (scroller && pinToTailKey > 0) {
        const tailAlreadyMounted =
          prev.conversationId === conversationId && prev.endIndex >= prev.totalBubbles;
        const previousTop = scroller.scrollTop;
        scroller.scrollTo({
          top: scroller.scrollHeight,
          behavior: tailAlreadyMounted ? resolveScrollBehavior('smooth') : 'auto',
        });
        notifySyntheticScrollIfZeroLayout(previousTop);
      }
    } else if (headRequested) {
      lastPinToHeadRef.current = pinToHeadKey;
      suppressAnchorRestoreRef.current = false;
      viewportAnchorRef.current = null;
      if (scroller && pinToHeadKey > 0) {
        const headAlreadyMounted =
          prev.conversationId === conversationId && prev.startIndex === 0;
        const previousTop = scroller.scrollTop;
        scroller.scrollTo({
          top: 0,
          behavior: headAlreadyMounted ? resolveScrollBehavior('smooth') : 'auto',
        });
        notifySyntheticScrollIfZeroLayout(previousTop);
      }
    } else if (jumpRequested && resolvedAnchorBubbleId) {
      const targetEl = findBubbleElement(listEl, resolvedAnchorBubbleId);
      if (targetEl) {
        lastHandledJumpTokenRef.current = committedJumpToken;
        suppressAnchorRestoreRef.current = false;
        viewportAnchorRef.current = null;
        if (scroller) {
          const scrollerRect = scroller.getBoundingClientRect();
          const targetRect = targetEl.getBoundingClientRect();
          const hasMeasuredTarget = targetRect.height > 0 || targetRect.top !== scrollerRect.top;
          const centeredTop = hasMeasuredTarget
            ? Math.max(
              0,
              (targetRect.top - scrollerRect.top + scroller.scrollTop)
                - (scroller.clientHeight / 2)
                + (targetRect.height / 2),
            )
            : Math.max(
              0,
              topSpacerHeight
                + Math.max(0, (indexByBubbleId.get(resolvedAnchorBubbleId) ?? startIndex) - startIndex)
                  * averageHeight
                - ((scroller.clientHeight || 400) / 2),
            );
          const sameSlice =
            prev.conversationId === conversationId
            && prev.startIndex === startIndex
            && prev.endIndex === endIndex;
          const nearby = Math.abs(centeredTop - scroller.scrollTop) <= (scroller.clientHeight || 600) * 1.5;
          const previousTop = scroller.scrollTop;
          scroller.scrollTo({
            top: centeredTop,
            behavior: sameSlice && nearby ? resolveScrollBehavior('smooth') : 'auto',
          });
          notifySyntheticScrollIfZeroLayout(previousTop);
        } else {
          targetEl.scrollIntoView?.({ behavior: resolveScrollBehavior('smooth'), block: 'center' });
        }
      }
    } else if (
      prev.conversationId === conversationId
      && scroller
      && listEl
      && (prev.startIndex !== startIndex || prev.firstBubbleId !== firstBubbleId)
    ) {
      if (!suppressAnchorRestoreRef.current && viewportAnchorRef.current) {
        const anchorEl = findBubbleElement(listEl, viewportAnchorRef.current.bubbleId);
        if (anchorEl) {
          const scrollerRect = scroller.getBoundingClientRect();
          const anchorRect = anchorEl.getBoundingClientRect();
          const elements = listBubbleElements(listEl);
          const hasDistinctRects =
            elements.length > 1
              ? elements[0].getBoundingClientRect().top !== elements[elements.length - 1].getBoundingClientRect().top
                || anchorRect.height > 0
              : anchorRect.height > 0;
          if (hasDistinctRects) {
            const currentOffset = anchorRect.top - scrollerRect.top;
            const delta = currentOffset - viewportAnchorRef.current.viewportTopOffset;
            if (Math.abs(delta) >= 0.5) {
              scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
            }
          } else if (topSpacerHeight !== prev.topSpacerHeight) {
            scroller.scrollTop = Math.max(0, scroller.scrollTop + (topSpacerHeight - prev.topSpacerHeight));
          }
        }
      } else if (!suppressAnchorRestoreRef.current && topSpacerHeight !== prev.topSpacerHeight) {
        const elements = listBubbleElements(listEl);
        const hasLayout = elements.length > 0 && elements[0].getBoundingClientRect().height > 0;
        if (!hasLayout) {
          scroller.scrollTop = Math.max(0, scroller.scrollTop + (topSpacerHeight - prev.topSpacerHeight));
        }
      }
      suppressAnchorRestoreRef.current = false;
    }

    prevLayoutRef.current = {
      conversationId,
      startIndex,
      endIndex,
      totalBubbles,
      firstBubbleId,
      topSpacerHeight,
    };

    recordMountedBubbleHeights(listEl);
    const freshAnchor = captureViewportAnchor(scroller, listEl);
    if (freshAnchor) {
      viewportAnchorRef.current = freshAnchor;
    }
  }, [
    averageHeight,
    committedJumpToken,
    conversationId,
    endIndex,
    hasEarlierMessages,
    indexByBubbleId,
    isLoadingEarlierMessages,
    measuredHeights,
    onLoadEarlierMessages,
    pinMode,
    pinToHeadKey,
    pinToTailKey,
    recordMountedBubbleHeights,
    renderableMessages,
    resolveScroller,
    resolvedAnchorBubbleId,
    startIndex,
    topSpacerHeight,
    totalBubbles,
    visibleMessages,
    windowSize,
  ]);

  // Measure scroller height and attach scroll + ResizeObserver listeners.
  useEffect(() => {
    const scroller = resolveScroller();
    const listEl = listRef.current;
    if (!scroller) return undefined;

    const syncViewportHeight = () => {
      const h = scroller.clientHeight;
      if (h > 0) {
        setViewportHeight((prev) => (Math.abs(prev - h) >= 24 ? h : prev));
      }
    };

    const handleScroll = () => {
      const snap = latestWindowRef.current;
      const freshAnchor = captureViewportAnchor(scroller, listEl);
      if (freshAnchor) {
        viewportAnchorRef.current = freshAnchor;
      }

      const distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

      if (
        snap.hasEarlierMessages
        && !snap.isLoadingEarlierMessages
        && snap.onLoadEarlierMessages
        && snap.startIndex <= EARLY_FETCH_BUBBLE_THRESHOLD
        && scroller.scrollTop <= snap.topSpacerHeight + Math.max(480, scroller.clientHeight)
        && Date.now() - lastAutoFetchAtRef.current >= ERROR_RETRY_COOLDOWN_MS
      ) {
        lastAutoFetchAtRef.current = Date.now();
        snap.onLoadEarlierMessages();
      }

      if (snap.totalBubbles <= snap.windowSize) return;

      if (snap.endIndex >= snap.totalBubbles && distanceFromBottom < CHAT_BOTTOM_TOLERANCE) {
        if (snap.pinMode.kind !== 'tail') {
          setPinMode({ kind: 'tail' });
        }
        return;
      }

      const elements = listBubbleElements(listEl);
      if (elements.length === 0) return;

      const edgeBufferPx = Math.max(320, (scroller.clientHeight || 400) * 0.75);
      const firstEl = elements[0];
      const lastEl = elements[elements.length - 1];
      const firstRect = firstEl.getBoundingClientRect();
      const lastRect = lastEl.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const hasDistinctRects =
        elements.length > 1
          ? firstRect.top !== lastRect.top || firstRect.height > 0
          : firstRect.height > 0;

      const applyCandidateMode = (nextMode: WindowPinMode, suppressRestore: boolean) => {
        const nextRange = resolveWindowRange(
          snap.totalBubbles,
          snap.windowSize,
          nextMode,
          snap.indexByBubbleId,
        );
        if (nextRange.startIndex !== snap.startIndex || nextRange.endIndex !== snap.endIndex) {
          suppressAnchorRestoreRef.current = suppressRestore;
          setPinMode(nextMode);
        }
      };

      if (hasDistinctRects) {
        const scrollerBottom = scrollerRect.top + (scroller.clientHeight || scrollerRect.height || 0);
        const completelyInTopSpacer = snap.startIndex > 0 && firstRect.top > scrollerBottom;
        const completelyInBottomSpacer = snap.endIndex < snap.totalBubbles && lastRect.bottom < scrollerRect.top;

        if (completelyInTopSpacer || completelyInBottomSpacer) {
          const targetIdx = findBubbleIndexAtOffset(
            snap.renderableMessages,
            snap.measuredHeights,
            snap.averageHeight,
            scroller.scrollTop,
          );
          const targetId = snap.renderableMessages[targetIdx]?.id;
          if (targetId) {
            applyCandidateMode(
              {
                kind: 'anchored',
                anchorBubbleId: targetId,
                offsetBeforeAnchor: Math.floor(snap.windowSize / 2),
              },
              true,
            );
          }
          return;
        }

        const aboveBufferPx = scrollerRect.top - firstRect.top;
        if (snap.startIndex > 0 && aboveBufferPx < edgeBufferPx) {
          const anchorId = freshAnchor?.bubbleId ?? snap.renderableMessages[snap.startIndex]?.id;
          if (anchorId) {
            applyCandidateMode(
              {
                kind: 'anchored',
                anchorBubbleId: anchorId,
                offsetBeforeAnchor: Math.floor(snap.windowSize * 0.65),
              },
              false,
            );
          }
          return;
        }

        const belowBufferPx = lastRect.bottom - scrollerBottom;
        if (snap.endIndex < snap.totalBubbles && belowBufferPx < edgeBufferPx) {
          const anchorId = freshAnchor?.bubbleId ?? snap.renderableMessages[Math.max(0, snap.endIndex - 1)]?.id;
          if (anchorId) {
            const candidate: WindowPinMode = {
              kind: 'anchored',
              anchorBubbleId: anchorId,
              offsetBeforeAnchor: Math.floor(snap.windowSize * 0.35),
            };
            const candidateRange = resolveWindowRange(
              snap.totalBubbles,
              snap.windowSize,
              candidate,
              snap.indexByBubbleId,
            );
            if (candidateRange.endIndex >= snap.totalBubbles && distanceFromBottom < CHAT_BOTTOM_TOLERANCE) {
              suppressAnchorRestoreRef.current = false;
              setPinMode({ kind: 'tail' });
            } else {
              applyCandidateMode(candidate, false);
            }
          }
        }
        return;
      }

      // Geometry fallback for environments without per-element bounding boxes (e.g. jsdom).
      const mountedSpanPx = (snap.endIndex - snap.startIndex) * snap.averageHeight;
      if (snap.startIndex > 0 && scroller.scrollTop < snap.topSpacerHeight + edgeBufferPx) {
        const targetIdx = findBubbleIndexAtOffset(
          snap.renderableMessages,
          snap.measuredHeights,
          snap.averageHeight,
          scroller.scrollTop,
        );
        const targetId = snap.renderableMessages[targetIdx]?.id;
        if (targetId) {
          applyCandidateMode(
            {
              kind: 'anchored',
              anchorBubbleId: targetId,
              offsetBeforeAnchor: Math.floor(snap.windowSize * 0.65),
            },
            false,
          );
        }
      } else if (
        snap.endIndex < snap.totalBubbles
        && scroller.scrollTop + (scroller.clientHeight || 400) > snap.topSpacerHeight + mountedSpanPx - edgeBufferPx
      ) {
        const targetIdx = findBubbleIndexAtOffset(
          snap.renderableMessages,
          snap.measuredHeights,
          snap.averageHeight,
          scroller.scrollTop,
        );
        const targetId = snap.renderableMessages[targetIdx]?.id;
        if (targetId) {
          applyCandidateMode(
            {
              kind: 'anchored',
              anchorBubbleId: targetId,
              offsetBeforeAnchor: Math.floor(snap.windowSize * 0.35),
            },
            false,
          );
        }
      }
    };

    scroller.addEventListener('scroll', handleScroll, { passive: true });
    let resizeObserver: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        syncViewportHeight();
        recordMountedBubbleHeights(listRef.current);
      });
      resizeObserver.observe(scroller);
      if (listEl) resizeObserver.observe(listEl);
    }

    return () => {
      scroller.removeEventListener('scroll', handleScroll);
      resizeObserver?.disconnect();
    };
  }, [conversationId, recordMountedBubbleHeights, resolveScroller, setPinMode]);

  // Automatically fetch the next older server history chunk whenever the window
  // approaches the head of currently hydrated messages.
  const oldestRawMessageId = messages[0]?.id ?? '';
  useEffect(() => {
    if (!hasEarlierMessages || isLoadingEarlierMessages || !onLoadEarlierMessages) return;
    if (startIndex > EARLY_FETCH_BUBBLE_THRESHOLD) return;
    const token = `${conversationId ?? ''}\u0000${oldestRawMessageId}`;
    if (lastAutoFetchTokenRef.current === token) return;
    lastAutoFetchTokenRef.current = token;
    lastAutoFetchAtRef.current = Date.now();
    onLoadEarlierMessages();
  }, [
    conversationId,
    hasEarlierMessages,
    isLoadingEarlierMessages,
    oldestRawMessageId,
    onLoadEarlierMessages,
    startIndex,
  ]);

  return {
    listRef,
    projection,
    visibleMessages,
    startIndex,
    endIndex,
    totalBubbles,
    topSpacerHeight,
    bottomSpacerHeight,
    resolvedAnchorBubbleId,
  };
}
