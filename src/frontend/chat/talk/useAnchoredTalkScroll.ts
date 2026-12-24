"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { KeyboardEvent, PointerEvent, TouchEvent, WheelEvent } from 'react';
import type { ReadingPlace } from './types';

interface AnchoredTalkScrollOptions {
  contentKey: string;
  latestMessageId?: string;
  before?: string;
  after?: string;
  initialReadingPlace?: ReadingPlace;
  onLoadBefore?: (cursor: string) => void | Promise<void>;
  onLoadAfter?: (cursor: string) => void | Promise<void>;
  onReadingPlace?: (place: ReadingPlace) => void;
}

interface Anchor {
  element: HTMLElement;
  messageId: string;
  top: number;
}

export function useAnchoredTalkScroll({
  contentKey,
  latestMessageId,
  before,
  after,
  initialReadingPlace,
  onLoadBefore,
  onLoadAfter,
  onReadingPlace,
}: AnchoredTalkScrollOptions) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<Anchor | undefined>(undefined);
  const followingRef = useRef(true);
  const initializedRef = useRef(false);
  const loadingBeforeRef = useRef<string | undefined>(undefined);
  const loadingAfterRef = useRef<string | undefined>(undefined);
  const readingFrameRef = useRef<number | undefined>(undefined);
  const anchorFrameRef = useRef<number | undefined>(undefined);
  const releaseAnchorFrameRef = useRef<number | undefined>(undefined);
  const restoringRef = useRef(false);
  const unseenIdsRef = useRef(new Set<string>());
  const lastContentKeyRef = useRef(contentKey);
  const [following, setFollowing] = useState(true);
  const [unseen, setUnseen] = useState(0);

  const stopRestoring = useCallback(() => {
    if (anchorFrameRef.current !== undefined) cancelAnimationFrame(anchorFrameRef.current);
    if (releaseAnchorFrameRef.current !== undefined) cancelAnimationFrame(releaseAnchorFrameRef.current);
    anchorFrameRef.current = undefined;
    releaseAnchorFrameRef.current = undefined;
    restoringRef.current = false;
  }, []);

  const rememberAnchor = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const top = container.getBoundingClientRect().top;
    const blocks = container.querySelectorAll<HTMLElement>('[data-talk-block][data-message-id]');
    let lower = 0;
    let upper = blocks.length - 1;
    let element: HTMLElement | undefined;
    while (lower <= upper) {
      const middle = Math.floor((lower + upper) / 2);
      const block = blocks.item(middle);
      if (block.getBoundingClientRect().bottom >= top) {
        element = block;
        upper = middle - 1;
      } else {
        lower = middle + 1;
      }
    }
    const messageId = element?.dataset.messageId;
    if (!element || !messageId) return;
    anchorRef.current = {
      element,
      messageId,
      top: element.getBoundingClientRect().top - top,
    };
  }, []);

  const restoreAnchor = useCallback(() => {
    if (!scrollRef.current || !anchorRef.current) {
      rememberAnchor();
      return;
    }
    const correct = () => {
      const container = scrollRef.current;
      const anchor = anchorRef.current;
      if (!container || !anchor) return;
      const replacement = typeof CSS === 'undefined'
        ? null
        : container.querySelector<HTMLElement>(
            `[data-talk-block][data-message-id="${CSS.escape(anchor.messageId)}"]`,
          );
      const element = anchor.element.isConnected ? anchor.element : replacement;
      if (!element) {
        rememberAnchor();
        return;
      }
      anchor.element = element;
      const containerTop = container.getBoundingClientRect().top;
      const change = element.getBoundingClientRect().top - containerTop - anchor.top;
      if (Math.abs(change) > 0.01) container.scrollTop += change;
    };
    if (releaseAnchorFrameRef.current !== undefined) {
      cancelAnimationFrame(releaseAnchorFrameRef.current);
      releaseAnchorFrameRef.current = undefined;
    }
    restoringRef.current = true;
    correct();
    if (anchorFrameRef.current === undefined) {
      anchorFrameRef.current = requestAnimationFrame(() => {
        anchorFrameRef.current = undefined;
        correct();
        releaseAnchorFrameRef.current = requestAnimationFrame(() => {
          releaseAnchorFrameRef.current = undefined;
          restoringRef.current = false;
        });
      });
    }
  }, [rememberAnchor]);

  const goToEnd = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
    followingRef.current = true;
    setFollowing(true);
    unseenIdsRef.current.clear();
    setUnseen(0);
    rememberAnchor();
  }, [rememberAnchor]);

  const stopFollowing = useCallback(() => {
    stopRestoring();
    if (!followingRef.current) return;
    followingRef.current = false;
    setFollowing(false);
    rememberAnchor();
  }, [rememberAnchor, stopRestoring]);

  const loadNearEdges = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const distanceFromEnd = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (before && container.scrollTop < container.clientHeight * 3 && loadingBeforeRef.current !== before) {
      loadingBeforeRef.current = before;
      rememberAnchor();
      void Promise.resolve(onLoadBefore?.(before)).finally(() => {
        if (loadingBeforeRef.current === before) loadingBeforeRef.current = undefined;
      });
    }
    if (after && distanceFromEnd < container.clientHeight * 3 && loadingAfterRef.current !== after) {
      loadingAfterRef.current = after;
      rememberAnchor();
      void Promise.resolve(onLoadAfter?.(after)).finally(() => {
        if (loadingAfterRef.current === after) loadingAfterRef.current = undefined;
      });
    }
  }, [after, before, onLoadAfter, onLoadBefore, rememberAnchor]);

  const reportReadingPlace = useCallback(() => {
    if (!onReadingPlace || readingFrameRef.current !== undefined) return;
    readingFrameRef.current = requestAnimationFrame(() => {
      readingFrameRef.current = undefined;
      const anchor = anchorRef.current;
      if (!anchor) return;
      onReadingPlace({ messageId: anchor.messageId, offset: anchor.top });
    });
  }, [onReadingPlace]);

  const onScroll = useCallback(() => {
    const container = scrollRef.current;
    if (!container || restoringRef.current) return;
    const distanceFromEnd = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceFromEnd <= 1) {
      followingRef.current = true;
      setFollowing(true);
      unseenIdsRef.current.clear();
      setUnseen(0);
    } else {
      rememberAnchor();
    }
    loadNearEdges();
    reportReadingPlace();
  }, [loadNearEdges, rememberAnchor, reportReadingPlace]);

  const onWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    if (event.deltaY < 0) stopFollowing();
  }, [stopFollowing]);

  const onTouchStart = useCallback((_event: TouchEvent<HTMLDivElement>) => {
    stopFollowing();
  }, [stopFollowing]);

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const container = scrollRef.current;
    if (container && event.clientX >= container.getBoundingClientRect().right - 20) stopFollowing();
  }, [stopFollowing]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) stopFollowing();
  }, [stopFollowing]);

  useEffect(() => {
    const selectionChanged = () => {
      const selection = document.getSelection();
      const container = scrollRef.current;
      if (!selection || selection.isCollapsed || !container) return;
      if (selection.anchorNode && container.contains(selection.anchorNode)) stopFollowing();
    };
    document.addEventListener('selectionchange', selectionChanged);
    return () => document.removeEventListener('selectionchange', selectionChanged);
  }, [stopFollowing]);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    if (!initializedRef.current) {
      initializedRef.current = true;
      const place = initialReadingPlace;
      const escaped = place && typeof CSS !== 'undefined' ? CSS.escape(place.messageId) : '';
      const target = escaped
        ? container.querySelector<HTMLElement>(`[data-message-id="${escaped}"]`)
        : null;
      if (target && place) {
        container.scrollTop += target.getBoundingClientRect().top
          - container.getBoundingClientRect().top
          - place.offset;
        followingRef.current = false;
        setFollowing(false);
      } else {
        container.scrollTop = container.scrollHeight;
      }
      rememberAnchor();
      return;
    }

    if (followingRef.current) {
      container.scrollTop = container.scrollHeight;
    } else {
      restoreAnchor();
      if (latestMessageId && contentKey !== lastContentKeyRef.current) {
        unseenIdsRef.current.add(latestMessageId);
        setUnseen(unseenIdsRef.current.size);
      }
    }
    lastContentKeyRef.current = contentKey;
    loadNearEdges();
  }, [
    contentKey,
    initialReadingPlace,
    latestMessageId,
    loadNearEdges,
    rememberAnchor,
    restoreAnchor,
  ]);

  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      const container = scrollRef.current;
      if (!container) return;
      if (followingRef.current) {
        container.scrollTop = container.scrollHeight;
      } else {
        restoreAnchor();
      }
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [rememberAnchor, restoreAnchor]);

  useEffect(() => () => {
    if (readingFrameRef.current !== undefined) cancelAnimationFrame(readingFrameRef.current);
    stopRestoring();
  }, [stopRestoring]);

  return {
    scrollRef,
    contentRef,
    following,
    unseen,
    goToEnd,
    rememberAnchor,
    scrollProps: {
      onScroll,
      onWheel,
      onTouchStart,
      onPointerDown,
      onKeyDown,
    },
  };
}
