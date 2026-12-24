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
  /** An agent or an automation that works right now and says so beside the sign: the page itself is there. */
  const isAtWork = (sign) => sign.closest('[aria-hidden="true"]') !== null || sign.parentElement.querySelector('[data-testid="run-status"]') !== null;
  const shown = (element) => element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true;
  const hasContent = () => {
    const main = document.querySelector('main');
    return Boolean(main) && main.innerText.trim().length > 0 && ![...document.querySelectorAll(waiting)].some((sign) => shown(sign) && !isAtWork(sign));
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

/** Texts that end where a box around them ends, and texts that stick out of the window. A text that ends in "…" or has its full wording in a tooltip counts as shortened, not as cut. */
export function measureLayout() {
  const visible = (element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const words = (element) => element.textContent.replace(/\s+/g, ' ').trim().slice(0, 60);
  const endsWithSign = (style) => style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none';
  const result = { cut: [], shortened: 0, sticksOut: [] };
  for (const element of document.body.querySelectorAll('*')) {
    const ownText = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    if (!ownText || !visible(element)) continue;
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = range.getBoundingClientRect();
    if (text.width <= 1 || text.height <= 1 || element.clientWidth === 1) continue;
    let hidden = false;
    let signed = Boolean(element.closest('[title]')) || element.hasAttribute('aria-label');
    let scrolls = false;
    for (let box = element; box && !hidden; box = box.parentElement) {
      const style = getComputedStyle(box);
      if (/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) { scrolls = true; break; }
      const edge = box.getBoundingClientRect();
      const clips = (overflow) => /hidden|clip/.test(overflow);
      signed ||= endsWithSign(style);
      hidden = (clips(style.overflowX) && (text.right > edge.right + 1 || text.left < edge.left - 1))
        || (clips(style.overflowY) && (text.bottom > edge.bottom + 2 || text.top < edge.top - 2));
    }
    if (hidden && signed) result.shortened += 1;
    else if (hidden) result.cut.push(words(element));
    else if (!scrolls && text.top < window.innerHeight && text.bottom > 0 && (text.right > window.innerWidth + 1 || text.left < -1)) result.sticksOut.push(words(element));
  }
  return result;
}

export function slowestRequests() {
  return performance.getEntriesByType('resource').sort((left, right) => right.duration - left.duration).slice(0, 5)
    .map(({ name, duration, startTime }) => ({ address: name.replace(location.origin, ''), tookMs: Math.round(duration), startedMs: Math.round(startTime) }));
}
