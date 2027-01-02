/** As the `ref` of what somebody just opened: it scrolls into view, whole and with its buttons, and stays wherever they scroll then. */
export function bringIntoView(opened: HTMLElement | null): void {
  opened?.scrollIntoView({ block: 'nearest' });
}

const LEAVES = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

/** Scrolls to what somebody just opened and stays there while it and what stands above it still grow, until the person does something. */
export function keepInView(opened: HTMLElement, block: ScrollLogicalPosition = 'nearest'): () => void {
  const show = () => opened.scrollIntoView({ block });
  const growing = new ResizeObserver(show);
  const leave = () => {
    growing.disconnect();
    LEAVES.forEach((act) => window.removeEventListener(act, leave));
  };
  LEAVES.forEach((act) => window.addEventListener(act, leave, { passive: true }));
  for (let part: HTMLElement | null = opened; part; part = part.parentElement) growing.observe(part);
  show();
  return leave;
}
