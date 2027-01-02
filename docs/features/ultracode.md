# Ultracode: workflows that run many helper agents

Issue [#1706](https://github.com/mario-andreschak/FLUJO/issues/1706). Ultracode lets the AI in a chat write a short
script that starts many helper agents, lets them work at the same time, and collects their answers. It follows the
shape of Claude Code's dynamic workflows, so AI models already know how to write one.

## Turning it on

- **For one message:** choose "Add" → "Many helpers at once" or type the word `ultracode` in your message. The word is
  highlighted in the message box. Only messages a person types count; automations, `/v1` and other apps never switch it on.
- **For a chat:** `/ultracode on` keeps workflows on and lets the AI decide when one helps; `/ultracode off` switches
  them off again. `/status` says which.
- **For an agent:** open the agent's AI step, open **More options for this step**, and pick **Many helpers at once**: **Never** (the default for saved agents), **When I ask for it**
  (only when the person asks for a workflow or parallel helpers, typed "ultracode", or chose "Many helpers at once") or **Whenever it helps**.
  A chat with an AI uses **When I ask for it**. In a FlowSpec this is the step field `ultracode`.

## What happens

1. When the chat asks first ("When it asks you"), a card asks "Let several helpers do this job?" and shows the
   workflow's name, its planned phases and its script. In a chat that asks only when it matters or not at all, as in
   automations and `/v1`, it runs without asking.
2. The workflow runs in the background, so you can keep chatting. A line above the message box says how many helpers
   work. It opens the details of the chat, with the phases and every helper with its state, time and tokens. There you
   can pause and continue the run, stop or restart one helper, or stop everything. During a pause no new helper starts, not even one that already waits for a free place;
   helpers that already work finish. Above 25 helpers or about 1.5 million tokens the card notes that the workflow is large.
3. Each helper is its own chat: it stands below yours in the list and in the details, and its questions appear in your
   chat and in the approval inbox. When you stop the chat, its helpers stop too.
4. When the workflow ends, its result arrives in the chat as "Result from Workflow: …" and the AI answers with it, even
   if it had already finished its turn.

`/workflows` lists the chat's workflows.

## Nothing waits for a restart

- Helpers never get "limit reached". When many work at once, a new one waits for a free place ("waiting for a free
  place") and starts by itself. How many work at once grows with the computer (one per 2 GiB of memory and half a processor, at least 2) and follows each AI: an agent
  program such as Claude Code or Codex, or a model on this computer, gets a smaller share. Settings →
  "Running and limits" shows and changes the numbers.
- A helper that waits for an answer of its AI, for an app or for its own helpers is never cut off, however long that
  takes; the AI that started it sees "no news since …" and can ask it or stop it. A helper that went quiet with nothing
  under way is continued where it stopped, and may stay quiet for longer each time. It is not declared dead after a
  number of tries. Repeating the same calls with the same results is an actual circle and ends with a clear message.
- When an AI reaches its usage limit, the workflow pauses and goes on after the reset. When an AI has no credits left,
  it pauses until you continue it.
- When an AI is busy and says when to come back, the helper waits exactly that long, however long it is. If the AI then refuses again at once, the pauses grow. A busy or
  unreachable AI that names no time is tried again after growing pauses up to five minutes until the person stops it.
  The chat shows when the wait began and when the next try will happen. The waiting counts as progress, so the helper
  is not restarted meanwhile. A normal agent step waits the same way.
- A workflow keeps starting helpers while it has work. It never waits for a go-ahead because it reached a helper count.
- Every helper's answer is kept in the workflow's run log. "Continue" on a stopped or failed workflow, or FLUJO itself
  after a restart, runs the script again: answers that did not change are taken from the log ("from the run log"),
  and only the first changed, failed or unfinished helper and those after it run again.

## Saving a workflow

- **Save as command:** gives the workflow a name such as `review`. Then `/review the rest of the message` runs it in any
  chat of the workspace, with the rest of the message as its input (`args`).
- **Save as agent:** creates a saved agent whose step runs the workflow with its input as `args`, so it also works in
  automations, `/v1` and over MCP. Its helpers use the agent's AI and apps.

## For script authors

```js
export const meta = { name: 'Review the release', description: 'Checks each change', phases: [{ title: 'Read' }, { title: 'Check' }] };
phase('Read');
const notes = await parallel(args.files.map((file) => () => agent(`Summarize the changes in ${file}`, { label: file })));
phase('Check');
const verdict = await agent(`Is this release safe? ${notes.join('\n')}`, {
  schema: { type: 'object', properties: { safe: { type: 'boolean' }, why: { type: 'string' } }, required: ['safe', 'why'] },
});
return verdict;
```

- `agent(prompt, { label, phase, schema, model, effort, apps, flow, checklist })` starts one helper and resolves to its
  answer: text, or JSON that matches `schema`. It resolves to `null` when the helper failed or was stopped. By default
  a helper uses the step's AI and apps; `apps` can only narrow them, `model` picks any connected AI, `flow` runs a
  saved agent and `checklist` gives the helper a to-do list.
- `parallel(functions)` waits for all; a failed one gives `null`. `pipeline(items, ...stages)` moves every item through
  the stages without waiting for the others; a stage gets `(previous, item, index)`, and a stage that throws gives
  `null` for that item.
- `phase(title)`, `log(message)`, `args` and `budget` (`total`, `spent()`, `remaining()` in tokens), plus
  `tools.<app>.<tool>(args)` and `callTool(name, args)` for the step's apps.
- The script runs in FLUJO's locked sandbox: no network, no files, no `import`. `Date.now()`, `Math.random()` and
  `new Date()` without arguments are switched off so a continued run replays exactly; pass times in `args`. There is
  no time, call or output limit. Busy computing without a pause is interrupted as an actual endless loop, and parallel
  calls wait for places that scale with the machine.
