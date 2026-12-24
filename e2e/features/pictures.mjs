/** Runs in the page, to see what a person sees: where the browser paints something, picture by picture. */
export function lookAtEveryPicture() {
  const scroller = () => document.querySelector('[data-testid="talk-scroller"]');
  const topOf = element => element.getBoundingClientRect().top - scroller().getBoundingClientRect().top;
  /**
   * Where the browser paints this element in the column, picture by picture. A new observer reports once, after all
   * other work of the picture, and says where both of them were in that picture.
   */
  const watch = (element, look = (rect, column) => Math.round(rect.top - column.top)) => {
    const seen = new Set();
    let goesOn = true;
    const next = () => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        seen.add(look(entry.boundingClientRect, entry.rootBounds));
      }, { root: scroller() });
      observer.observe(element);
      if (goesOn) requestAnimationFrame(next);
    };
    next();
    return () => {
      goesOn = false;
      return [...seen];
    };
  };
  const firstVisible = (what = '[data-message]') => [...scroller().querySelectorAll(what)]
    .find(element => topOf(element) >= 0);
  window.look = {
    scroller, watch, firstVisible,
    toTop: element => { scroller().scrollTop += topOf(element); },
    toEnd: () => scroller().scrollHeight - scroller().scrollTop - scroller().clientHeight,
    pictures: count => new Promise(resolve => {
      const next = () => (count -= 1) < 0 ? resolve() : requestAnimationFrame(next);
      next();
    }),
  };
}

/** Watches the first visible block while something happens, and says where all it was painted. */
export async function placesOfFirstVisible(page, happens) {
  await page.evaluate(() => {
    window.stopLooking = window.look.watch(window.look.firstVisible('[data-message], p, li, tr'));
  });
  await happens();
  await page.evaluate(() => window.look.pictures(10));
  return page.evaluate(() => window.stopLooking());
}

/** FLUJO's note about the daily count comes when it wants to and covers the lower part of a small page. */
export async function closeNotices(page) {
  const notice = page.getByRole('alert').filter({ hasText: /Anonymous daily activity|anonyme Teilen der täglichen Aktivität/ });
  await page.addLocatorHandler(notice, () => notice.getByRole('button').last().click());
}
