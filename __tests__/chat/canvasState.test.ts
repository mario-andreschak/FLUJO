/**
 * Unit tests for the canvas state helpers (issue #216).
 *
 * The docked MCP-Apps canvas keeps a conversation-level map of live apps keyed
 * by `serverName::uri`. These pure helpers own the load-bearing behaviour the
 * dock relies on: identity keying, open/focus, live update-in-place (badge on
 * background, silent on active), LRU ordering, the 16-tab cap + eviction, and
 * close/refocus. This suite locks that behaviour in.
 */

import {
  appsKeptRunning,
  appsToRest,
  canvasKey,
  canvasEntries,
  emptyCanvasState,
  openCanvasApp,
  updateCanvasApp,
  setActiveCanvasTab,
  markRead,
  closeCanvasApp,
  hasUnread,
  shouldOpenCanvasApp,
  type CanvasState,
} from '@/frontend/components/Chat/canvasState';

const open = (
  state: CanvasState,
  serverName: string,
  uri: string,
  now: number,
  extra: Record<string, unknown> = {},
) => openCanvasApp(state, { serverName, uri, ...extra }, now);

describe('canvasKey', () => {
  it('derives identity from serverName + uri (no server-specific fields)', () => {
    expect(canvasKey('fs', 'ui://devcanvas/diff')).toBe('fs::ui://devcanvas/diff');
  });

  it('routes the same serverName::uri to the same entry, different to a new one', () => {
    let s = open(emptyCanvasState, 'fs', 'ui://a', 1);
    s = open(s, 'fs', 'ui://a', 2); // same key
    expect(s.order).toEqual(['fs::ui://a']);
    s = open(s, 'fs', 'ui://b', 3); // different key
    expect(s.order).toEqual(['fs::ui://a', 'fs::ui://b']);
  });
});

describe('openCanvasApp', () => {
  it('adds a new entry, focuses it, and marks it read', () => {
    const state = openCanvasApp(
      emptyCanvasState,
      { serverName: 'fs', uri: 'ui://a', toolName: 'write_file', resultContent: '{"content":[]}' },
      100,
    );
    expect(state.activeKey).toBe('fs::ui://a');
    const e = state.entries['fs::ui://a'];
    expect(e.unread).toBe(false);
    expect(e.toolName).toBe('write_file');
    expect(e.latestResultContent).toBe('{"content":[]}');
    expect(e.lastActiveAt).toBe(100);
  });

  it('re-opening an existing key refreshes payload without duplicating', () => {
    const s = open(emptyCanvasState, 'fs', 'ui://a', 1, { resultContent: 'v1' });
    const again = openCanvasApp(s, { serverName: 'fs', uri: 'ui://a', resultContent: 'v2' }, 5);
    expect(again.order).toEqual(['fs::ui://a']);
    expect(again.entries['fs::ui://a'].latestResultContent).toBe('v2');
    expect(again.activeKey).toBe('fs::ui://a');
  });
});

describe('updateCanvasApp (live re-feed)', () => {
  it('is a no-op for a key that is not open', () => {
    const s = updateCanvasApp(emptyCanvasState, { serverName: 'fs', uri: 'ui://x', resultContent: 'z' }, 9);
    expect(s).toBe(emptyCanvasState);
  });

  it('updates the ACTIVE tab silently (no unread badge) and bumps recency', () => {
    let s = open(emptyCanvasState, 'fs', 'ui://a', 1);
    s = updateCanvasApp(s, { serverName: 'fs', uri: 'ui://a', resultContent: 'new' }, 50);
    const e = s.entries['fs::ui://a'];
    expect(e.unread).toBe(false);
    expect(e.latestResultContent).toBe('new');
    expect(e.updatedAt).toBe(50);
    expect(e.lastActiveAt).toBe(50);
  });

  it('sets the unread badge when the updated tab is in the BACKGROUND', () => {
    let s = open(emptyCanvasState, 'fs', 'ui://a', 1); // a active... then open b
    s = open(s, 'fs', 'ui://b', 2); // b becomes active, a is background
    s = updateCanvasApp(s, { serverName: 'fs', uri: 'ui://a', resultContent: 'bg' }, 99);
    expect(s.entries['fs::ui://a'].unread).toBe(true);
    expect(s.entries['fs::ui://a'].lastActiveAt).toBe(1); // recency NOT bumped for background
    expect(s.entries['fs::ui://b'].unread).toBe(false);
    expect(hasUnread(s)).toBe(true);
  });
});

describe('setActiveCanvasTab / markRead', () => {
  it('activating a tab clears its unread badge and bumps recency', () => {
    let s = open(emptyCanvasState, 'fs', 'ui://a', 1);
    s = open(s, 'fs', 'ui://b', 2);
    s = updateCanvasApp(s, { serverName: 'fs', uri: 'ui://a', resultContent: 'bg' }, 3);
    expect(s.entries['fs::ui://a'].unread).toBe(true);
    s = setActiveCanvasTab(s, 'fs::ui://a', 10);
    expect(s.activeKey).toBe('fs::ui://a');
    expect(s.entries['fs::ui://a'].unread).toBe(false);
    expect(s.entries['fs::ui://a'].lastActiveAt).toBe(10);
  });

  it('markRead clears a badge without changing focus', () => {
    let s = open(emptyCanvasState, 'fs', 'ui://a', 1);
    s = open(s, 'fs', 'ui://b', 2);
    s = updateCanvasApp(s, { serverName: 'fs', uri: 'ui://a', resultContent: 'bg' }, 3);
    s = markRead(s, 'fs::ui://a');
    expect(s.entries['fs::ui://a'].unread).toBe(false);
    expect(s.activeKey).toBe('fs::ui://b');
  });
});

describe('how many apps run at once', () => {
  it('grows with the memory of the device, and every app keeps its tab', () => {
    let s = emptyCanvasState;
    for (let index = 0; index < 100; index++) s = open(s, 'fs', `ui://app/${index}`, index);
    expect(s.order).toHaveLength(100);
    expect(appsKeptRunning()).toBe(16);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { deviceMemory: 32 } });
    expect(appsKeptRunning()).toBe(64);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: undefined });
  });

  it('lets the apps nobody looked at for the longest time rest, and never a visible one', () => {
    let s = open(emptyCanvasState, 'fs', 'ui://a', 10);
    s = open(s, 'fs', 'ui://b', 20);
    s = open(s, 'fs', 'ui://c', 30);
    s = setActiveCanvasTab(s, 'fs::ui://a', 40);
    const apps = Object.values(s.entries);
    expect(appsToRest(apps, new Set(['fs::ui://a']), 3)).toEqual([]);
    expect(appsToRest(apps, new Set(['fs::ui://a']), 2)).toEqual(['fs::ui://b']);
    expect(appsToRest(apps, new Set(['fs::ui://b']), 1)).toEqual(['fs::ui://c', 'fs::ui://a']);
  });
});

describe('shouldOpenCanvasApp (issue #375 regression)', () => {
  it('a manual open always wins, regardless of dismissed/suppressed/healthy', () => {
    expect(shouldOpenCanvasApp({ automatic: false, dismissed: true, suppressed: true, healthy: false })).toBe(true);
  });

  it('an automatic open with no dismissal/suppression proceeds', () => {
    expect(shouldOpenCanvasApp({ automatic: true, dismissed: false, suppressed: false })).toBe(true);
  });

  it('collapsing the dock (suppressed) blocks every further automatic open, even for a fresh app', () => {
    expect(shouldOpenCanvasApp({ automatic: true, dismissed: false, suppressed: true })).toBe(false);
  });

  it('an individually-dismissed app stays closed for automatic opens', () => {
    expect(shouldOpenCanvasApp({ automatic: true, dismissed: true, suppressed: false })).toBe(false);
  });

  it('an errored/unhealthy frame is never auto-docked, even if not dismissed/suppressed', () => {
    expect(shouldOpenCanvasApp({ automatic: true, dismissed: false, suppressed: false, healthy: false })).toBe(false);
  });

  it('healthy=true (or omitted) does not itself force an open past dismissal/suppression', () => {
    expect(shouldOpenCanvasApp({ automatic: true, dismissed: true, suppressed: false, healthy: true })).toBe(false);
  });
});

describe('closeCanvasApp', () => {
  it('removes a tab and refocuses the most-recently-active survivor', () => {
    let s: CanvasState = emptyCanvasState;
    s = open(s, 'fs', 'ui://a', 10);
    s = open(s, 'fs', 'ui://b', 20);
    s = open(s, 'fs', 'ui://c', 30); // c active
    s = closeCanvasApp(s, 'fs::ui://c');
    expect(s.entries['fs::ui://c']).toBeUndefined();
    expect(s.activeKey).toBe('fs::ui://b'); // newest survivor
    expect(canvasEntries(s).map((e) => e.key)).toEqual(['fs::ui://a', 'fs::ui://b']);
  });

  it('closing the last tab leaves an empty, hidden dock', () => {
    let s = open(emptyCanvasState, 'fs', 'ui://a', 1);
    s = closeCanvasApp(s, 'fs::ui://a');
    expect(s.activeKey).toBeNull();
    expect(canvasEntries(s)).toEqual([]);
  });

  it('closing a background tab keeps the active tab focused', () => {
    let s: CanvasState = emptyCanvasState;
    s = open(s, 'fs', 'ui://a', 10);
    s = open(s, 'fs', 'ui://b', 20); // b active
    s = closeCanvasApp(s, 'fs::ui://a');
    expect(s.activeKey).toBe('fs::ui://b');
  });
});
