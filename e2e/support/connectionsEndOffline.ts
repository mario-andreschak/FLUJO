import type { BrowserContext } from '@playwright/test';

/** A browser that is told to be offline goes on hearing a connection it has already. With this it falls silent, as in real life. */
export const connectionsEndOffline = (context: BrowserContext) => context.addInitScript(() => {
  const Source = window.EventSource;
  window.EventSource = class extends Source {
    constructor(address: string | URL, options?: EventSourceInit) {
      super(address, options);
      window.addEventListener('offline', () => {
        this.close();
        this.dispatchEvent(new Event('error'));
      }, { once: true });
    }
  };
});
