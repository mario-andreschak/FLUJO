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
  const scroll = createTalkScroll(scroller, content, { hasEnd: () => true, onFollowing: () => undefined, onMoved: () => undefined });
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
