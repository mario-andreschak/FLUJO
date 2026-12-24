// What a page does while it loads, seen from inside the browser: when the first real content stands, when nothing moves
// any more, what jumped, what blocked, and which texts are cut. Everything here runs in the page.

/** Installed before the page's own code. Collects into window.__watch. */
export function watchPage() {
  const watch = { firstContentAt: undefined, lastChangeAt: 0, changes: {}, shift: 0, jumps: [], longTask: 0 };
  Object.defineProperty(window, '__watch', { value: watch });
  const nameOf = (node) => {
    const element = node?.nodeType === 1 ? node : node?.parentElement;
    if (!element) return 'text';
    const label = element.closest('[aria-label],[data-testid]');
    return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${label ? ` in "${label.getAttribute('aria-label') ?? label.dataset.testid}"` : ''}`;
  };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) watch.longTask = Math.max(watch.longTask, entry.duration);
  }).observe({ type: 'longtask', buffered: true });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) continue;
      watch.shift += entry.value;
      watch.lastChangeAt = Math.max(watch.lastChangeAt, entry.startTime);
      if (watch.jumps.length < 8) watch.jumps.push({ by: Number(entry.value.toFixed(4)), what: [...new Set(entry.sources.map((source) => nameOf(source.node)))].slice(0, 3) });
    }
  }).observe({ type: 'layout-shift', buffered: true });

  const waiting = '.app-loading, [role="progressbar"]:not([aria-valuenow]), .MuiSkeleton-root';
  const agentAtWork = (sign) => sign.parentElement.querySelector('[data-testid="run-status"]') !== null;
  const shown = (element) => element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true;
  const hasContent = () => {
    const main = document.querySelector('main');
    return Boolean(main) && main.innerText.trim().length > 0 && ![...document.querySelectorAll(waiting)].some((sign) => shown(sign) && !agentAtWork(sign));
  };
  const look = () => {
    if (watch.firstContentAt === undefined && hasContent()) watch.firstContentAt = performance.now();
    if (watch.firstContentAt === undefined) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  new MutationObserver((records) => {
    const now = performance.now();
    for (const { target, type } of records) {
      if (!document.querySelector('main')?.contains(target)) continue;
      watch.lastChangeAt = now;
      const what = `${nameOf(target)} (${type})`;
      watch.changes[what] = (watch.changes[what] ?? 0) + 1;
    }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
}

/** Texts that are cut off and things that stick out of the window. A cut text whose full wording is one hover or one label away counts as shortened. */
export function measureLayout() {
  const visible = (element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const words = (element) => element.textContent.replace(/\s+/g, ' ').trim().slice(0, 60);
  const result = { cut: [], shortened: 0, sticksOut: [], pageWiderThanWindow: Math.max(0, document.scrollingElement.scrollWidth - window.innerWidth) };
  const scrolls = (element) => /auto|scroll/.test(getComputedStyle(element).overflowX);
  const insideScroller = (element) => { for (let up = element.parentElement; up; up = up.parentElement) if (scrolls(up)) return true; return false; };
  for (const element of document.body.querySelectorAll('*')) {
    const ownText = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
    if (!ownText || !visible(element)) continue;
    const box = element.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) continue;
    const style = getComputedStyle(element);
    const wide = element.scrollWidth > element.clientWidth + 1 && /hidden|clip/.test(style.overflowX) && element.clientWidth > 0;
    const tall = element.scrollHeight > element.clientHeight + 2 && /hidden|clip/.test(style.overflowY) && element.clientHeight > 0;
    if (wide || tall) {
      const said = style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none' || element.closest('[title],[aria-label]');
      if (said) result.shortened += 1;
      else result.cut.push(words(element));
    }
    if (box.top < window.innerHeight && box.bottom > 0 && (box.right > window.innerWidth + 1 || box.left < -1) && !insideScroller(element)) result.sticksOut.push(words(element));
  }
  return result;
}
