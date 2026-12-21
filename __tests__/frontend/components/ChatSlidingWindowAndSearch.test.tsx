/** @jest-environment jsdom */

import React, { useMemo, useRef, useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThemeProvider } from '@mui/material/styles';
import ChatMessages from '@/frontend/components/Chat/ChatMessages';
import ChatTranscriptSearch from '@/frontend/components/Chat/ChatTranscriptSearch';
import {
  buildSearchableBubbles,
  findConversationSearchMatches,
} from '@/frontend/components/Chat/conversationSearch';
import { useChatScrollNav } from '@/frontend/components/Chat/hooks/useChatScrollNav';
import ScrollNavCluster from '@/frontend/components/shared/ScrollNavCluster';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import type { ChatMessage } from '@/frontend/components/Chat/chatApiContent';
import { installScrollStubs } from '../../helpers/scrollStub';

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  __esModule: true,
  default: () => null,
}));

function buildConversationMessages(total: number): ChatMessage[] {
  return Array.from({ length: total }, (_, idx) => ({
    id: `m-${idx}`,
    timestamp: 1_700_000_000_000 + idx * 1000,
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content:
      idx === 5
        ? `Early milestone needle alpha-omega at index ${idx}`
        : idx === 120
          ? `Middle milestone needle alpha-omega at index ${idx}`
          : idx === 460
            ? `Recent milestone needle alpha-omega at index ${idx}`
            : `Regular conversation turn ${idx}`,
  })) as ChatMessage[];
}

/**
 * Installs deterministic variable-height DOM layout rects on a scroll container
 * and its children (top spacer, mounted `[data-ask-flujo-message-id]` bubbles,
 * and bottom spacer) so `useLayoutEffect` anchor compensation runs against real
 * pixel coordinates in jsdom.
 */
function attachDynamicBubbleLayout(
  scroller: HTMLElement,
  heightForId: (id: string) => number,
  stubs: ReturnType<typeof installScrollStubs>,
  clientHeight = 500,
) {
  const computeOffsets = () => {
    let cursor = 0;
    const offsets = new Map<Element, { top: number; height: number }>();
    const topSpacer = scroller.querySelector<HTMLElement>('[data-testid="chat-window-top-spacer"]');
    if (topSpacer) {
      const h = Number.parseFloat(topSpacer.style.height || '0') || 0;
      offsets.set(topSpacer, { top: cursor, height: h });
      cursor += h;
    }
    const bubbles = Array.from(scroller.querySelectorAll<HTMLElement>('[data-ask-flujo-message-id]'));
    for (const bubble of bubbles) {
      const id = bubble.getAttribute('data-ask-flujo-message-id') ?? '';
      const h = heightForId(id);
      offsets.set(bubble, { top: cursor, height: h - 10 });
      cursor += h;
    }
    const bottomSpacer = scroller.querySelector<HTMLElement>('[data-testid="chat-window-bottom-spacer"]');
    if (bottomSpacer) {
      const h = Number.parseFloat(bottomSpacer.style.height || '0') || 0;
      offsets.set(bottomSpacer, { top: cursor, height: h });
      cursor += h;
    }
    stubs.setGeometry({ scrollHeight: Math.max(clientHeight, cursor), clientHeight });
    return offsets;
  };

  scroller.getBoundingClientRect = () => ({
    top: 0,
    bottom: clientHeight,
    left: 0,
    right: 800,
    width: 800,
    height: clientHeight,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  }) as DOMRect;

  const syncBubbleRects = () => {
    const initial = computeOffsets();
    for (const [el] of initial) {
      (el as HTMLElement).getBoundingClientRect = () => {
        const latest = computeOffsets().get(el) ?? { top: 0, height: 86 };
        const top = latest.top - scroller.scrollTop;
        return {
          top,
          bottom: top + latest.height,
          left: 0,
          right: 800,
          width: 800,
          height: latest.height,
          x: 0,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      };
    }
  };

  syncBubbleRects();
  return { syncBubbleRects, computeOffsets };
}

describe('Chat sliding message window and full-conversation search (#1861)', () => {
  let stubs: ReturnType<typeof installScrollStubs>;

  beforeEach(() => {
    stubs = installScrollStubs({ scrollHeight: 55_000, clientHeight: 500 });
  });

  afterEach(() => {
    stubs.restore();
  });

  it('mounts a bounded sliding window for 500 messages with zero manual load buttons', () => {
    const allMessages = buildConversationMessages(500);
    const scrollRef = { current: null as HTMLDivElement | null };

    const { container } = render(
      <ThemeProvider theme={createAppTheme('light')}>
        <div
          data-testid="chat-scroller"
          ref={(el) => { scrollRef.current = el; }}
          style={{ overflowY: 'auto', height: 500 }}
        >
          <ChatMessages
            messages={allMessages}
            conversationId="conv-500"
            scrollContainerRef={scrollRef}
            hasEarlierMessages
            onLoadEarlierMessages={() => undefined}
            onToggleDisabled={() => undefined}
            onSplitConversation={() => undefined}
          />
        </div>
      </ThemeProvider>,
    );

    expect(screen.queryByRole('button', { name: /earlier messages/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /load full history/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /load more/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /load all/i })).toBeNull();

    const mountedBubbles = container.querySelectorAll('[data-ask-flujo-message-id]');
    expect(mountedBubbles.length).toBeGreaterThanOrEqual(60);
    expect(mountedBubbles.length).toBeLessThanOrEqual(140);
    expect(screen.getByText('Regular conversation turn 499')).toBeInTheDocument();
    expect(screen.queryByText('Regular conversation turn 0')).toBeNull();
    expect(screen.getByTestId('chat-window-top-spacer')).toBeInTheDocument();
  });

  it('slides upward and downward smoothly while preserving the visible anchor bubble viewport offset to 0px', () => {
    const allMessages = buildConversationMessages(260);
    // Variable heights (80px .. 230px) to prove anchor compensation absorbs estimation differences.
    const heightForId = (id: string) => {
      const idx = Number.parseInt(id.replace('m-', ''), 10) || 0;
      return 80 + ((idx * 37) % 150);
    };

    function WindowHarness({ messages }: { messages: ChatMessage[] }) {
      const scrollerRef = useRef<HTMLDivElement | null>(null);
      return (
        <ThemeProvider theme={createAppTheme('light')}>
          <div data-testid="chat-scroller" ref={scrollerRef} style={{ overflowY: 'auto', height: 500 }}>
            <ChatMessages
              messages={messages}
              conversationId="conv-anchor"
              scrollContainerRef={scrollerRef}
              onToggleDisabled={() => undefined}
              onSplitConversation={() => undefined}
            />
          </div>
        </ThemeProvider>
      );
    }

    const { getByTestId } = render(<WindowHarness messages={allMessages} />);
    const scroller = getByTestId('chat-scroller');
    const layout = attachDynamicBubbleLayout(scroller, heightForId, stubs, 500);

    // Start near the bottom (initial 85-bubble tail window is m-175 .. m-259), then
    // scroll up near the top edge of the mounted slice so bubble m-177 sits 24px below viewport top.
    const findBubble = (id: string) =>
      scroller.querySelector<HTMLElement>(`[data-ask-flujo-message-id="${id}"]`);

    expect(findBubble('m-259')).not.toBeNull();
    expect(findBubble('m-177')).not.toBeNull();

    const m177InitialOffsets = layout.computeOffsets().get(findBubble('m-177')!)!;
    scroller.scrollTop = m177InitialOffsets.top - 24;
    layout.syncBubbleRects();
    const beforeShiftViewportTop = findBubble('m-177')!.getBoundingClientRect().top;
    expect(beforeShiftViewportTop).toBe(24);

    // Install rect stubs before the window shift render too via MutationObserver so
    // newly mounted bubbles report their variable heights inside useLayoutEffect!
    const mo = new MutationObserver(() => layout.syncBubbleRects());
    mo.observe(scroller, { childList: true, subtree: true });

    try {
      act(() => {
        fireEvent.scroll(scroller);
      });

      // Earlier messages (e.g. m-140) mounted above m-177, while tail messages (m-259) unmounted!
      expect(findBubble('m-140')).not.toBeNull();
      expect(findBubble('m-259')).toBeNull();
      expect(screen.getByTestId('chat-window-bottom-spacer')).toBeInTheDocument();

      // Anchor m-177 remained at the EXACT same 24px viewport coordinate despite variable bubble heights!
      const afterShiftViewportTop = findBubble('m-177')!.getBoundingClientRect().top;
      expect(Math.abs(afterShiftViewportTop - beforeShiftViewportTop)).toBeLessThan(1);

      // Now scroll back down near the bottom edge of the shifted window and verify smooth downward slide.
      const mountedNow = Array.from(scroller.querySelectorAll<HTMLElement>('[data-ask-flujo-message-id]'));
      const nearBottomBubble = mountedNow[mountedNow.length - 3];
      const nearBottomId = nearBottomBubble.getAttribute('data-ask-flujo-message-id')!;
      const nearBottomOffset = layout.computeOffsets().get(nearBottomBubble)!;
      scroller.scrollTop = nearBottomOffset.top - 40;
      const beforeDownShiftTop = findBubble(nearBottomId)!.getBoundingClientRect().top;

      act(() => {
        fireEvent.scroll(scroller);
      });

      const afterDownShiftTop = findBubble(nearBottomId)!.getBoundingClientRect().top;
      expect(Math.abs(afterDownShiftTop - beforeDownShiftTop)).toBeLessThan(1);
    } finally {
      mo.disconnect();
    }
  });

  it('searches the entire 500-message conversation transparently (fetching unhydrated history) and jumps the window to matches', async () => {
    const fullHistory = buildConversationMessages(500);
    const initialHydratedSuffix = fullHistory.slice(300); // Only m-300 .. m-499 loaded initially!
    const hydrateFullSpy = jest.fn();

    function FullChatSearchHarness() {
      const [messages, setMessages] = useState<ChatMessage[]>(initialHydratedSuffix);
      const [truncated, setTruncated] = useState(true);
      const [searchOpen, setSearchOpen] = useState(false);
      const [query, setQuery] = useState('');
      const [selectedBubbleId, setSelectedBubbleId] = useState<string | null>(null);
      const [jumpKey, setJumpKey] = useState(0);
      const [tailKey, setTailKey] = useState(0);
      const [headKey, setHeadKey] = useState(0);

      const nav = useChatScrollNav({
        conversationId: 'conv-search-500',
        messages,
        onJumpToLatest: () => setTailKey((k) => k + 1),
        onScrollToTop: () => setHeadKey((k) => k + 1),
      });

      const loadAllHistory = () => {
        hydrateFullSpy();
        setMessages(fullHistory);
        setTruncated(false);
      };

      React.useEffect(() => {
        if (searchOpen && query.trim().length > 0 && truncated) {
          loadAllHistory();
        }
      }, [searchOpen, query, truncated]);

      const searchable = useMemo(
        () => (searchOpen ? buildSearchableBubbles(messages) : []),
        [messages, searchOpen],
      );
      const matches = useMemo(
        () => (searchOpen ? findConversationSearchMatches(searchable, query) : []),
        [searchable, searchOpen, query],
      );
      const activeIdx = useMemo(() => {
        if (matches.length === 0) return -1;
        if (selectedBubbleId) {
          const idx = matches.findIndex((m) => m.bubbleId === selectedBubbleId);
          if (idx >= 0) return idx;
        }
        return 0;
      }, [matches, selectedBubbleId]);

      const activeBubbleId = activeIdx >= 0 ? matches[activeIdx].bubbleId : null;
      React.useLayoutEffect(() => {
        if (activeBubbleId) nav.unpinFromBottom();
      }, [activeBubbleId, jumpKey, nav]);

      return (
        <ThemeProvider theme={createAppTheme('light')}>
          <button type="button" onClick={() => setSearchOpen(true)}>
            Search in conversation
          </button>
          <ChatTranscriptSearch
            open={searchOpen}
            query={query}
            onQueryChange={(q) => {
              setQuery(q);
              setSelectedBubbleId(null);
            }}
            matchCount={matches.length}
            activeMatchOrdinal={activeIdx >= 0 ? activeIdx + 1 : 0}
            isLoadingHistory={truncated && query.trim().length > 0}
            onNext={() => {
              if (!matches.length) return;
              const next = (activeIdx + 1) % matches.length;
              setSelectedBubbleId(matches[next].bubbleId);
              setJumpKey((k) => k + 1);
            }}
            onPrevious={() => {
              if (!matches.length) return;
              const prev = activeIdx <= 0 ? matches.length - 1 : activeIdx - 1;
              setSelectedBubbleId(matches[prev].bubbleId);
              setJumpKey((k) => k + 1);
            }}
            onClose={() => {
              setSearchOpen(false);
              setQuery('');
              setSelectedBubbleId(null);
            }}
          />
          <div data-testid="chat-scroller" {...nav.containerProps} style={{ overflowY: 'auto', height: 500 }}>
            <ChatMessages
              messages={messages}
              conversationId="conv-search-500"
              scrollContainerRef={nav.scrollRef}
              hasEarlierMessages={truncated}
              onLoadEarlierMessages={loadAllHistory}
              anchorMessageId={activeBubbleId}
              anchorRequestKey={jumpKey}
              pinToTailKey={tailKey}
              pinToHeadKey={headKey}
              onToggleDisabled={() => undefined}
              onSplitConversation={() => undefined}
            />
          </div>
          <ScrollNavCluster
            show
            actions={nav.actions}
            disabled={nav.disabled}
            onAction={nav.onAction}
            labels={{
              top: 'Scroll to top of loaded messages',
              up: 'Scroll to beginning of last message',
              bottom: 'Scroll to latest messages',
            }}
          />
        </ThemeProvider>
      );
    }

    render(<FullChatSearchHarness />);

    // Initially, only the tail window around m-499 is mounted; m-5 is neither mounted nor even hydrated!
    expect(screen.getByText('Regular conversation turn 499')).toBeInTheDocument();
    expect(screen.queryByText(/Early milestone needle alpha-omega/)).toBeNull();
    expect(hydrateFullSpy).not.toHaveBeenCalled();

    // Open in-chat search and query for "alpha-omega" (matches m-5, m-120, m-460 across the 500 messages).
    fireEvent.click(screen.getByRole('button', { name: 'Search in conversation' }));
    const input = screen.getByRole('textbox', { name: 'Find in conversation' });
    fireEvent.change(input, { target: { value: 'alpha-omega' } });

    // Full conversation hydrates transparently, finds all 3 matches ("1 of 3"), and shifts the window to m-5!
    await waitFor(() => expect(hydrateFullSpy).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('chat-transcript-search-count')).toHaveTextContent('1 of 3');
    expect(await screen.findByText('Early milestone needle alpha-omega at index 5')).toBeInTheDocument();
    // Tail bubble m-499 is unmounted while the sliding window is centered near m-5!
    expect(screen.queryByText('Regular conversation turn 499')).toBeNull();

    // Jump to Next match -> "2 of 3" (m-120), sliding the window to center around m-120!
    fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
    expect(screen.getByTestId('chat-transcript-search-count')).toHaveTextContent('2 of 3');
    expect(await screen.findByText('Middle milestone needle alpha-omega at index 120')).toBeInTheDocument();

    // Jump to Next match -> "3 of 3" (m-460)!
    fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
    expect(screen.getByTestId('chat-transcript-search-count')).toHaveTextContent('3 of 3');
    expect(await screen.findByText('Recent milestone needle alpha-omega at index 460')).toBeInTheDocument();

    // Jump to Previous match -> back to "2 of 3" (m-120)!
    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
    expect(screen.getByTestId('chat-transcript-search-count')).toHaveTextContent('2 of 3');
    expect(await screen.findByText('Middle milestone needle alpha-omega at index 120')).toBeInTheDocument();

    // Close search and click "Scroll to latest messages" -> snaps sliding window back to m-499!
    fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
    expect(screen.queryByTestId('chat-transcript-search')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Scroll to latest messages' }));
    expect(await screen.findByText('Regular conversation turn 499')).toBeInTheDocument();
  });
});
