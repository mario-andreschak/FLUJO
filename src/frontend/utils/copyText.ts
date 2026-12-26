import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/utils/copyText');

let refused: string | undefined;
const watchers = new Set<() => void>();

function tell(next: string | undefined): void {
  refused = next;
  watchers.forEach((watcher) => watcher());
}

/** What a browser did not let FLUJO copy. It stands on the page, marked, until the person copied it by hand. */
export const notCopied = {
  get: (): string | undefined => refused,
  watch(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => { watchers.delete(watcher); };
  },
  forget: (): void => tell(undefined),
};

/**
 * The way to copy at an address without https, where the browser has no clipboard for a page. The browser says that it
 * copied also when nothing was marked, so only the event in which the text was handed over counts. The marked field lies
 * beside the focus, because an open menu or question takes the focus back from everything outside of it.
 */
function copyMarkedText(text: string): boolean {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  Object.assign(field.style, { position: 'fixed', top: '0', left: '-9999px' });
  let wasHandedOver = false;
  const handOver = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    event.stopImmediatePropagation();
    wasHandedOver = true;
  };
  (focused === document.body ? focused : focused.parentElement ?? document.body).append(field);
  document.addEventListener('copy', handOver, true);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand('copy') && wasHandedOver;
  } catch (error) {
    log.warn('The browser knows no other way to copy', { error });
    return false;
  } finally {
    document.removeEventListener('copy', handOver, true);
    field.remove();
    focused.focus({ preventScroll: true });
  }
}

/** Copies a text, and says whether the person has it now. When the browser refuses, the text appears for copying by hand. */
export async function copyText(text: string): Promise<boolean> {
  let isCopied = false;
  try {
    await navigator.clipboard.writeText(text);
    isCopied = true;
  } catch {
    isCopied = copyMarkedText(text);
  }
  tell(isCopied ? undefined : text);
  return isCopied;
}
