/** Runs in the page, to see what a person sees: where the browser paints something, picture by picture. */
export function lookAtEveryPicture() {
  const scroller = () => document.querySelector('[data-testid="talk-scroller"]');
  const lineOf = side => scroller().getBoundingClientRect()[side];
  /** Where the browser paints this element, picture by picture. A new observer reports once, after all other work of the picture. */
  const watch = (element, look = rect => Math.round(rect.top - lineOf('top'))) => {
    const seen = new Set();
    let goesOn = true;
    const next = () => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        seen.add(look(entry.boundingClientRect));
      });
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
    .find(element => element.getBoundingClientRect().top >= lineOf('top'));
  window.look = {
    scroller, watch, firstVisible, lineOf,
    toTop: element => { scroller().scrollTop += element.getBoundingClientRect().top - lineOf('top'); },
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
