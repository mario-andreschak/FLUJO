/** Ends an answer where the model wrote one of the app's stop sequences, whatever provider the model has. */
export class StopSequences {
  private held = '';
  private hit: string | null = null;

  constructor(private readonly sequences: readonly string[] = []) {}

  get reached(): string | null {
    return this.hit;
  }

  /** The text that may go to the app now; what could still become a stop sequence is held back. */
  push(text: string): string {
    if (this.hit !== null) return '';
    const all = this.held + text;
    const first = this.sequences
      .map(sequence => ({ sequence, at: all.indexOf(sequence) }))
      .filter(({ at }) => at >= 0)
      .sort((a, b) => a.at - b.at)[0];
    if (first) {
      this.hit = first.sequence;
      this.held = '';
      return all.slice(0, first.at);
    }
    let split = all.length;
    for (const sequence of this.sequences) {
      for (let size = Math.min(sequence.length - 1, all.length); size > all.length - split; size--) {
        if (sequence.startsWith(all.slice(all.length - size))) split = all.length - size;
      }
    }
    this.held = all.slice(split);
    return all.slice(0, split);
  }

  /** What was held back, when the text ended without a stop sequence. */
  rest(): string {
    const held = this.held;
    this.held = '';
    return held;
  }
}
