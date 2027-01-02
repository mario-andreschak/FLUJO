/** @jest-environment ./jest.environment.jsdom.cjs */
import {
  constrainFloatingRect,
  fixedOriginOffset,
  resizeFloatingRect,
} from '@/frontend/appViews/pulling';

describe('floating MCP App resizing', () => {
  it('shrinks from every moving edge while preserving the opposite edge', () => {
    const start = { x: 100, y: 80, width: 800, height: 600 };

    expect(resizeFloatingRect(
      start,
      'bottom-right',
      -260,
      -180,
      { width: 1200, height: 900 },
      { width: 480, height: 320 },
    )).toEqual({ x: 100, y: 80, width: 540, height: 420 });

    expect(resizeFloatingRect(
      start,
      'top-left',
      260,
      180,
      { width: 1200, height: 900 },
      { width: 480, height: 320 },
    )).toEqual({ x: 360, y: 260, width: 540, height: 420 });
  });

  it('clamps aggressive shrinking and viewport changes', () => {
    expect(resizeFloatingRect(
      { x: 100, y: 80, width: 800, height: 600 },
      'bottom-right',
      -2_000,
      -2_000,
      { width: 1200, height: 900 },
      { width: 480, height: 320 },
    )).toEqual({ x: 100, y: 80, width: 480, height: 320 });

    expect(constrainFloatingRect(
      { x: 700, y: 500, width: 800, height: 600 },
      { width: 900, height: 700 },
      { width: 480, height: 320 },
    )).toEqual({ x: 100, y: 100, width: 800, height: 600 });
  });

  // #371: a dragged panel must never park its resize handles off screen.
  it('keeps a dragged panel fully inside the viewport', () => {
    const size = { width: 800, height: 600 };
    const room = { width: 1200, height: 900 };
    const least = { width: 480, height: 320 };
    expect(constrainFloatingRect({ x: 1100, y: 850, ...size }, room, least)).toEqual({ x: 400, y: 300, ...size });
    expect(constrainFloatingRect({ x: -240, y: -180, ...size }, room, least)).toEqual({ x: 0, y: 0, ...size });
  });
});

// #371: `backdrop-filter` on MUI's glass Dialog paper makes it the containing
// block for `position: fixed`, so viewport pointer coordinates must be rebased
// before they are written back as left/top.
describe('floating panel containing-block compensation', () => {
  const fakeFixedElement = (
    applied: { left: number; top: number },
    rendered: { left: number; top: number },
    position = 'fixed',
  ) => ({
    getBoundingClientRect: () => ({ left: rendered.left, top: rendered.top }),
    __style: { position, left: `${applied.left}px`, top: `${applied.top}px` },
  }) as unknown as HTMLElement;

  const originalGetComputedStyle = window.getComputedStyle;
  beforeEach(() => {
    Object.defineProperty(window, 'getComputedStyle', {
      configurable: true,
      writable: true,
      value: (element: HTMLElement & { __style?: CSSStyleDeclaration }) =>
        element.__style ?? originalGetComputedStyle(element),
    });
  });
  afterEach(() => {
    Object.defineProperty(window, 'getComputedStyle', {
      configurable: true,
      writable: true,
      value: originalGetComputedStyle,
    });
  });

  it('reports the offset of a shifted containing block', () => {
    // Panel asked for left/top 100/80 but paints at 340/260 => origin 240/180.
    expect(fixedOriginOffset(
      fakeFixedElement({ left: 100, top: 80 }, { left: 340, top: 260 }),
    )).toEqual({ x: 240, y: 180 });
  });

  it('stays neutral for a true viewport anchor, sub-pixel noise and non-fixed boxes', () => {
    expect(fixedOriginOffset(
      fakeFixedElement({ left: 100, top: 80 }, { left: 100, top: 80 }),
    )).toEqual({ x: 0, y: 0 });

    expect(fixedOriginOffset(
      fakeFixedElement({ left: 100, top: 80 }, { left: 100.4, top: 80.3 }),
    )).toEqual({ x: 0, y: 0 });

    expect(fixedOriginOffset(
      fakeFixedElement({ left: 100, top: 80 }, { left: 340, top: 260 }, 'absolute'),
    )).toEqual({ x: 0, y: 0 });

    expect(fixedOriginOffset(null)).toEqual({ x: 0, y: 0 });
  });
});
