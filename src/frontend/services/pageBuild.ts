/** Marks a part whose fields save themselves: what is not saved yet has the browser ask, and the rest is not lost. */
export const SAVES_ITSELF = 'data-saves-itself';

let own: string | undefined;
let isOutdated = false;
let newAddress: string | undefined;
const watchers = new Set<() => void>();
const typedInto = new Set<HTMLElement>();

function noteTyping({ target }: Event): void {
  if (target instanceof HTMLElement && target.closest(`[${SAVES_ITSELF}]`)) return;
  for (const field of typedInto) if (!field.isConnected) typedInto.delete(field);
  if (target instanceof HTMLElement) typedInto.add(target);
}
if (typeof document !== 'undefined') document.addEventListener('input', noteTyping, true);

const holdsText = (field: HTMLElement) =>
  field.isConnected && Boolean(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : field.textContent);

/** Whether something typed here would be gone, or a part of the page would have the browser ask before it is closed. */
function wouldLoseSomething(): boolean {
  if ([...typedInto].some(holdsText)) return true;
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  return closing.defaultPrevented;
}

/**
 * This page belongs to the FLUJO that made it. When another version answers, the page is loaded again where the person is.
 * While that would lose something they typed, RenewedNotice says so and leaves the moment to them.
 */
export function answeredBy(build: string | undefined): void {
  if (build === undefined) return;
  own ??= build;
  const isOther = own !== build;
  if (isOther && !wouldLoseSomething()) {
    window.location.reload();
    return;
  }
  isOutdated = isOther;
  for (const watcher of watchers) watcher();
}

/** FLUJO answers at another address now, so the page goes there, with the same care. */
export function movedTo(address: string): void {
  newAddress = address;
  if (!wouldLoseSomething()) {
    outdatedPage.load();
    return;
  }
  isOutdated = true;
  for (const watcher of watchers) watcher();
}

export const outdatedPage = {
  load: (): void => (newAddress === undefined ? window.location.reload() : window.location.assign(newAddress)),
  watch(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => { watchers.delete(watcher); };
  },
  is: () => isOutdated,
};
