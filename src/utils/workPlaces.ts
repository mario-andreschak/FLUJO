/**
 * Places for work of one kind. Whoever finds all of them taken waits, oldest
 * first, until one is given back or its signal ends the wait; nobody is refused.
 */
export class WorkPlaces {
  private taken = 0;
  private readonly waiting = new Set<() => void>();

  constructor(private readonly capacity: () => number) {}

  /** Resolves with the call that gives the place back. Rejects with the signal's reason. */
  async take(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.waiting.size > 0 || this.taken >= this.capacity()) {
      await new Promise<void>((resolve, reject) => {
        const leave = () => {
          this.waiting.delete(enter);
          signal?.removeEventListener('abort', giveUp);
        };
        const enter = () => { leave(); this.taken++; resolve(); };
        const giveUp = () => { leave(); reject(signal!.reason); };
        signal?.addEventListener('abort', giveUp, { once: true });
        this.waiting.add(enter);
      });
    } else this.taken++;
    let returned = false;
    return () => {
      if (returned) return;
      returned = true;
      this.taken--;
      for (const enter of this.waiting) {
        if (this.taken >= this.capacity()) return;
        enter();
      }
    };
  }
}
