/** @jest-environment ./jest.environment.jsdom.cjs */
import { createTalkScroll } from '@/frontend/chat/talk/talkScroll';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';

const VIEW = 500;

/** A talk whose height the test sets, and frames the browser draws only when the test says so. */
function talk() {
  let height = 2_000;
  const frames: FrameRequestCallback[] = [];
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
  const scroller = document.createElement('div');
  const content = scroller.appendChild(document.createElement('div'));
  document.body.append(scroller);
  Object.defineProperties(scroller, {
    clientHeight: { value: VIEW },
    scrollHeight: { get: () => height },
  });
  scroller.scrollTop = height - VIEW;
  const scroll = createTalkScroll(scroller, content, { hasBegin: () => true, hasEnd: () => true, onFollowing: () => undefined, onMoved: () => undefined });
  scroll.settle();
  return {
    scroll,
    grow() {
      height += 40;
      scroll.settle();
    },
    /** The person moves the talk, and the page hears of it. */
    scrollTo(top: number) {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event('scroll'));
    },
    end: () => height - VIEW,
    drawFrames(count: number) {
      for (let drawn = 0; drawn < count; drawn += 1) frames.splice(0).forEach(frame => frame(0));
    },
  };
}

beforeAll(letTheBrowserMeasure);
afterEach(() => {
  jest.restoreAllMocks();
  document.body.replaceChildren();
});

test('follows from the end the person saw, also when text came before the page heard of the scrolling', () => {
  const { scroll, grow, scrollTo, end } = talk();
  scrollTo(400);
  expect(scroll.isFollowing()).toBe(false);
  const seen = end();
  grow();
  grow();
  scrollTo(seen);
  expect(scroll.isFollowing()).toBe(true);
});

test('does not follow from a place that was the end some frames ago', () => {
  const { scroll, grow, scrollTo, end, drawFrames } = talk();
  scrollTo(400);
  const before = end();
  grow();
  drawFrames(3);
  scrollTo(before);
  expect(scroll.isFollowing()).toBe(false);
});

describe('a question', () => {
  /** A talk of one long answer and a question with fields, in a window whose height the test sets. */
  function questionOf(height: number) {
    let view = VIEW;
    const above = 1_000;
    const scroller = document.createElement('div');
    scroller.innerHTML = `<div><div data-turn data-message="1"></div>
      <div data-asks><label class="MuiFormControl-root" id="town"><input></label></div></div>`;
    document.body.append(scroller);
    const content = scroller.firstElementChild as HTMLElement;
    Object.defineProperties(scroller, { clientHeight: { get: () => view }, scrollHeight: { value: above + height } });
    const stands = (selector: string, top: number, tall: number) => {
      scroller.querySelector(selector)!.getBoundingClientRect = () => new DOMRect(0, top - scroller.scrollTop, 300, tall);
    };
    stands('[data-turn]', 0, above);
    stands('[data-asks]', above, height);
    stands('#town', above + 300, 60);
    const scroll = createTalkScroll(scroller, content, { hasBegin: () => true, hasEnd: () => true, onFollowing: () => undefined, onMoved: () => undefined });
    scroll.settle();
    return {
      scroller, scroll, above,
      /** The keyboard of a phone takes a part of the window. */
      shrinkTo(next: number) {
        view = next;
        scroll.settle();
      },
      field: scroller.querySelector('input')!,
      question: scroller.querySelector<HTMLElement>('[data-asks]')!,
    };
  }

  beforeAll(() => {
    global.DOMRect ??= class {
      constructor(readonly x: number, readonly y: number, readonly width: number, readonly height: number) {}
      get top() { return this.y; }
      get bottom() { return this.y + this.height; }
    } as typeof DOMRect;
  });

  test('that is longer than the view is shown from its beginning', () => {
    const { scroller, above } = questionOf(900);
    expect(scroller.scrollTop).toBe(above - 16);
  });

  test('that fits is shown with the end of the talk', () => {
    const { scroller, above } = questionOf(200);
    expect(scroller.scrollTop).toBe(above + 200 - VIEW);
  });

  test('does not jump when a selection in a tall question is cleared', () => {
    const { scroller, question } = questionOf(900);
    let marked = true;
    jest.spyOn(document, 'getSelection').mockImplementation(() => marked ? {
      isCollapsed: false,
      anchorNode: question,
      anchorOffset: 0,
      focusNode: question,
      focusOffset: 1,
    } as unknown as Selection : null);
    document.dispatchEvent(new Event('selectionchange'));
    scroller.scrollTop = 1_200;
    scroller.dispatchEvent(new Event('scroll'));

    marked = false;
    document.dispatchEvent(new Event('selectionchange'));

    expect(scroller.scrollTop).toBe(1_200);
  });

  test('keeps the field somebody writes in above the keyboard, and leaves the person who scrolls alone', () => {
    const { scroller, above, shrinkTo, field } = questionOf(900);
    field.focus();
    shrinkTo(240);
    expect(scroller.scrollTop).toBe(above + 300 + 60 + 16 - 240);
    scroller.scrollTop = above + 500;
    scroller.dispatchEvent(new Event('scroll'));
    expect(scroller.scrollTop).toBe(above + 500);
  });
});
