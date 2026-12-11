/**
 * The workflow API inside the code-mode sandbox (#1706), with Claude Code's
 * names: agent(), parallel(), pipeline(), phase(), log(), args and budget,
 * next to code mode's tools.<app>.<tool>() and callTool(). It is plain
 * JavaScript evaluated in QuickJS after code mode's own prelude; its only way
 * out is code mode's `__flujoCall` channel, under names the engine reserves.
 *
 * Date.now(), Math.random() and new Date() without arguments throw, so a
 * resumed run takes the same path and replays its finished helpers exactly.
 */

export const WORKFLOW_CALL_PREFIX = '__workflow.';
export const WORKFLOW_AGENT_CALL = `${WORKFLOW_CALL_PREFIX}agent`;
export const WORKFLOW_PHASE_CALL = `${WORKFLOW_CALL_PREFIX}phase`;
export const WORKFLOW_LOG_CALL = `${WORKFLOW_CALL_PREFIX}log`;

export interface WorkflowPreludeInput {
  args: unknown;
  /** Token budget of the run; null means no budget. */
  budgetTotal: number | null;
}

export function buildWorkflowPrelude(input: WorkflowPreludeInput): string {
  const context = JSON.stringify({ args: input.args === undefined ? null : input.args, budgetTotal: input.budgetTotal });
  return String.raw`
(() => {
  const context = JSON.parse(${JSON.stringify(context)});
  const send = async (name, payload) => {
    const reply = JSON.parse(await __flujoCall(name, JSON.stringify(payload === undefined ? {} : payload)));
    if (!reply.ok) throw new Error(reply.error);
    return reply.value === undefined ? undefined : JSON.parse(reply.value);
  };
  const stop = (what) => {
    throw new Error(what + ' is switched off in workflows, so a resumed run replays exactly. Pass times and random choices in args instead.');
  };
  const RealDate = Date;
  function WorkflowDate(...values) {
    if (!new.target) stop('Date()');
    if (values.length === 0) stop('new Date() without arguments');
    return new RealDate(...values);
  }
  WorkflowDate.prototype = RealDate.prototype;
  WorkflowDate.UTC = RealDate.UTC;
  WorkflowDate.parse = RealDate.parse;
  WorkflowDate.now = () => stop('Date.now()');
  globalThis.Date = WorkflowDate;
  Math.random = () => stop('Math.random()');

  let spent = 0;
  let currentPhase = null;
  globalThis.args = context.args;
  globalThis.budget = Object.freeze({
    total: context.budgetTotal,
    spent: () => spent,
    remaining: () => context.budgetTotal === null ? Infinity : Math.max(0, context.budgetTotal - spent),
  });
  globalThis.phase = (title) => {
    currentPhase = String(title);
    send(${JSON.stringify(WORKFLOW_PHASE_CALL)}, { title: currentPhase }).catch(() => undefined);
  };
  globalThis.log = (...parts) => {
    const message = parts.map((part) => typeof part === 'string' ? part : JSON.stringify(part)).join(' ');
    send(${JSON.stringify(WORKFLOW_LOG_CALL)}, { message }).catch(() => undefined);
  };
  globalThis.agent = async (prompt, options) => {
    const given = options && typeof options === 'object' ? options : {};
    const reply = await send(${JSON.stringify(WORKFLOW_AGENT_CALL)}, {
      prompt: String(prompt),
      options: { ...given, phase: given.phase === undefined ? currentPhase : given.phase },
    });
    if (reply && reply.usage) spent += (reply.usage.inputTokens || 0) + (reply.usage.outputTokens || 0);
    return reply && reply.value !== undefined ? reply.value : null;
  };
  globalThis.parallel = async (thunks) => {
    if (!Array.isArray(thunks)) throw new TypeError('parallel() takes a list of functions.');
    return Promise.all(thunks.map(async (thunk) => {
      try { return await (typeof thunk === 'function' ? thunk() : thunk); } catch (error) { return null; }
    }));
  };
  globalThis.pipeline = async (items, ...stages) => {
    if (!Array.isArray(items)) throw new TypeError('pipeline() takes a list of items first.');
    return Promise.all(items.map(async (item, index) => {
      let previous = item;
      for (const stage of stages) {
        try { previous = await stage(previous, item, index); } catch (error) { return null; }
      }
      return previous;
    }));
  };
})();
`;
}
