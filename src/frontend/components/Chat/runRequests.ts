/** One call that starts or resumes a conversation's run; made only by {@link RunRequests.begin}. */
export interface RunRequest {
  readonly conversationId: string;
  readonly seq: number;
}

/**
 * Tells the reply to a conversation's newest request apart from a late reply
 * to an earlier one (#1451). Every call that starts or resumes a run (send,
 * tool answer, debugger step or continue) begins a request first. When a reply
 * arrives after a newer request for the same conversation went out, it is
 * about an earlier run, and the newer run owns the live view and the debugger.
 */
export class RunRequests {
  private lastSeq = 0;
  private readonly newest = new Map<string, number>();

  begin(conversationId: string): RunRequest {
    this.lastSeq += 1;
    this.newest.set(conversationId, this.lastSeq);
    return { conversationId, seq: this.lastSeq };
  }

  isNewest(request: RunRequest): boolean {
    return this.newestSeq(request.conversationId) === request.seq;
  }

  /** The newest request of a conversation; a different value later means that a run was started in between. */
  newestSeq(conversationId: string): number | undefined {
    return this.newest.get(conversationId);
  }
}
