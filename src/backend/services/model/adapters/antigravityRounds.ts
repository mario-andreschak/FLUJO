/**
 * Counts the rounds of FLUJO's "Max turns" setting: the AI's answers that call tools. One answer can call many
 * tools at once and is still one round. agy reports usage once per answer, before that answer's tool calls.
 */
export class AntigravityRounds {
  private used = 0;
  private newAnswer = true;

  constructor(private readonly limit: number) {}

  /** The AI gave another answer. */
  answered(): void {
    this.newAnswer = true;
  }

  /** A new tool call; false when its round is one more than the step may take. */
  toolCalled(): boolean {
    if (this.newAnswer) this.used++;
    this.newAnswer = false;
    return this.used <= this.limit;
  }
}

/** The run loop reads `max_turns` here and asks the step once more, without tools, for a closing summary. */
export const antigravityRoundsUsedUp = (): Error => new Error('Antigravity used every round of this step (error_max_turns).');
