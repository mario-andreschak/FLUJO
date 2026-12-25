export const FOLDED = 'flujo-ui:frame:narrow';
/** The World has a fold of its own: it begins folded, because it needs the room. */
export const FOLDED_IN_WORLD = 'flujo-ui:frame:narrow-in-world';
export const WIDTH = 'flujo-ui:frame:width';

export const USUAL_WIDTH = 264;
export const NARROWEST = 208;
/** Beside the widest column the page has the room it has beside the usual one in the narrowest window. */
export const PAGE_KEEPS = 736;
const FOLDED_WIDTH = 57;

/** From this width of the window the column stands beside the page. Below it the page has the whole width. */
export const COLUMN_BESIDE_PAGE = '(min-width: 1000px)';

export const WORLD = '/world';

export function columnWidth(isFolded: boolean, width: number): string {
  return isFolded ? `${FOLDED_WIDTH}px` : `clamp(${NARROWEST}px, ${width}px, 100vw - ${PAGE_KEEPS}px)`;
}

/**
 * Runs before the first paint and gives the page that is still loading the column as this device remembers it, so
 * nothing moves when the frame takes its place.
 */
export const columnScript = `
(() => {
  const read = (key, usual) => {
    try { return JSON.parse(window.localStorage.getItem(key)) ?? usual; } catch { return usual; }
  };
  const world = window.location.pathname === '${WORLD}';
  const folded = read(world ? '${FOLDED_IN_WORLD}' : '${FOLDED}', world);
  const width = folded ? '${FOLDED_WIDTH}px' : 'clamp(${NARROWEST}px, ' + read('${WIDTH}', ${USUAL_WIDTH}) + 'px, 100vw - ${PAGE_KEEPS}px)';
  const inside = window.frameElement?.getAttribute('data-flujo-avatar-panel') === 'true';
  document.documentElement.style.setProperty('--column-width', inside ? '0px' : width);
})();
`;
