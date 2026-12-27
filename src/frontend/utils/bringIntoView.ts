/** As the `ref` of what somebody just opened: it scrolls into view, whole and with its buttons, and stays wherever they scroll then. */
export function bringIntoView(opened: HTMLElement | null): void {
  opened?.scrollIntoView({ block: 'nearest' });
}
