/** True while the page sits in a background tab or a minimised window, where reading again only costs. */
export function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}
