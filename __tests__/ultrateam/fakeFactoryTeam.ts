/**
 * A stand-in for `flujo-factory/team` (not in Jest's ESM transform list): one shared board the tests steer.
 * Use: jest.mock('flujo-factory/team', () => jest.requireActual('./fakeFactoryTeam'), { virtual: true }).
 */

export type Wait = { reason: string; actions: Array<Record<string, unknown>>; unread?: number; open?: number; done?: boolean; fingerprint?: string };
export type Batch = { events: unknown[]; cursor: string; more?: boolean };

export const board = {
  waits: new Map<string, Wait[]>(),
  pending: new Map<string, { actions: Array<Record<string, unknown>>; done?: boolean }>(),
  listeners: [] as Array<(batch: { events: unknown[] }) => void>,
  supervisorCalls: [] as Array<[string, unknown]>,
  memberCalls: [] as Array<[string, string, unknown]>,
  added: [] as Array<Record<string, unknown>>,
  created: [] as Array<Record<string, unknown>>,
  tasks: [] as Array<Record<string, unknown>>,
  /** Board history: `events({after})` gives the batch whose `after` matches. */
  history: new Map<string | 0, Batch>(),
  /** How many boards were opened. */
  opened: 0,
  /** Stands in for the board's list of tasks when set: it can fail, or be held up. */
  listTasks: null as (() => Promise<unknown>) | null,
  addRefusal: null as string | null,
  goalStatus: 'working',
  goalRead: null as (() => Promise<void>) | null,
  /** What happens while a board call by that name runs, before it answers. */
  during: new Map<string, () => Promise<unknown>>(),
  /** Like FACTORY, a paused board takes no new members and no messages. */
  paused: false,
  /** The accepted work's files as FACTORY reads them: `size` in bytes (the text's own by default), `done` once all of it was read. */
  candidateFiles: null as Array<{ path: string; text: string | Buffer }> | null,
  /** Answers `factory_verification` (a task's tests); without one there is no run. */
  verify: null as ((args: Record<string, unknown>) => unknown) | null,
  /** The programs of outside members, as `factory_workers` lists them. */
  workers: [] as Array<{ agentId: string; state: string }>,
  /** What `factory_artifact` reads: the output of a test run. */
  output: {} as Record<string, unknown>,
  reset() {
    this.verify = null; this.output = {}; this.workers = [];
    this.waits.clear(); this.pending.clear(); this.listeners.length = 0; this.supervisorCalls.length = 0; this.memberCalls.length = 0;
    this.added.length = 0; this.created.length = 0; this.tasks.length = 0; this.history.clear(); this.addRefusal = null; this.goalStatus = 'working'; this.goalRead = null; this.paused = false; this.opened = 0; this.listTasks = null;
    this.candidateFiles = null; this.during.clear();
  },
};

class FakeMember {
  constructor(public agentId: string) {}
  async about() {
    return { tools: [{ name: 'factory_workflow', description: 'The job board.', inputSchema: { type: 'object' } }] };
  }
  async prompt(options: { instructions?: string; rolePrompt?: string } = {}) {
    return `You are ${this.agentId}, one agent of a FACTORY team.\n${options.rolePrompt ?? 'role'}\n${options.instructions ?? ''}`;
  }
  async pending() {
    const pending = board.pending.get(this.agentId);
    return { open: 1, actions: pending?.actions ?? [], unread: 0, fingerprint: '', done: pending?.done ?? false };
  }
  async waitForWork(options: { signal?: AbortSignal } = {}): Promise<Wait> {
    const queue = board.waits.get(this.agentId) ?? [];
    const next = queue.shift();
    if (next) return next;
    return new Promise((resolve) => {
      if (options.signal?.aborted) return resolve({ reason: 'aborted', actions: [] });
      options.signal?.addEventListener('abort', () => resolve({ reason: 'aborted', actions: [] }), { once: true });
    });
  }
  async call(name: string, args: Record<string, unknown> = {}) {
    if (this.agentId === 'root') board.supervisorCalls.push([name, args]);
    else board.memberCalls.push([this.agentId, name, args]);
    await board.during.get(name)?.();
    if (name === 'factory_pause') board.paused = true;
    if (name === 'factory_resume') board.paused = false;
    if (name === 'factory_message' && board.paused) throw new Error('Factory is paused.');
    if (name === 'factory_workflow' && args.action === 'get') { await board.goalRead?.(); return { status: board.goalStatus, candidate: { id: 'goal-v1', summary: 'The guide.' } }; }
    if (name === 'factory_workflow' && args.action === 'list') return board.listTasks ? board.listTasks() : { tasks: board.tasks };
    if (name === 'factory_candidate_files') {
      const files = (board.candidateFiles ?? [{ path: 'guide.md', text: '# Guide\n' }]).map((file) => ({ path: file.path, bytes: Buffer.from(file.text as string) }));
      if (!args.path) {
        const after = Number(args.after ?? 0);
        return { files: files.slice(after, after + 100).map(({ path, bytes }) => ({ path, size: bytes.length })), next: after + 100 < files.length ? after + 100 : null };
      }
      const { bytes } = files.find((entry) => entry.path === args.path)!;
      const offset = Number(args.offset ?? 0);
      const part = bytes.subarray(offset, offset + 65_536);
      return { text: part.toString('utf8'), base64: part.toString('base64'), size: bytes.length, nextOffset: offset + part.length, done: offset + part.length === bytes.length };
    }
    if (name === 'factory_status') return { control: { status: board.paused ? 'paused' : 'active' } };
    if (name === 'factory_verification') {
      if (!board.verify) throw new Error('Verifier run not found.');
      return board.verify(args);
    }
    if (name === 'factory_artifact') return { data: Buffer.from(JSON.stringify(board.output)).toString('base64'), done: true };
    if (name === 'factory_workers') return { workers: board.workers };
    if (name === 'factory_message') return { messageId: 'm-sent', recipient: args.recipient };
    return {};
  }
}

export class BesideTeam {
  constructor(public database: string) { board.opened += 1; }
  member(id: string) { return new FakeMember(id); }
  supervisor() { return new FakeMember('root'); }
  subscribe(listener: (batch: { events: unknown[] }) => void) { board.listeners.push(listener); return () => undefined; }
  async events({ after = 0, last }: { after?: string | 0; last?: number } = {}): Promise<Batch> {
    const batches = [...board.history.values()];
    if (last !== undefined) return { events: batches.flatMap((batch) => batch.events).slice(-last), cursor: batches.at(-1)?.cursor ?? 'tf1:start', more: false };
    return { more: false, ...(board.history.get(after) ?? { events: [], cursor: after || 'tf1:start' }) };
  }
  async overview() {
    const { tasks } = await (board.listTasks?.() ?? { tasks: board.tasks }) as { tasks: unknown[] };
    return { tasks, workers: board.workers, agents: [...board.pending].map(([id, { done = false }]) => ({ id, unread: 0, done })) };
  }
  async testRun() {
    await board.during.get('testRun')?.();
    return null;
  }
  async recordFailedTest({ candidateId, ...given }: { candidateId: string; gate: unknown; runId: string; reason: string }) {
    board.tasks.find((task) => (task.candidate as { id: string }).id === candidateId)!.status = 'revision_required';
    return { ...given, outcome: 'failed', diagnosticsRef: 'sha256:none' };
  }
  notify() { /* nothing */ }
  async close() { /* nothing */ }
  async create(input: Record<string, unknown>) { board.created.push(input); }
  async addMember(input: Record<string, unknown>) {
    if (board.addRefusal) throw new Error(board.addRefusal);
    if (board.paused) throw new Error('Factory is paused.');
    board.added.push(input);
  }
}
