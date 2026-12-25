/**
 * The canonical FlowSpec documentation (issue #14 follow-up: FlowSpec as the public
 * authoring contract).
 *
 * FlowSpec is the semantic flow-authoring format: what the flow-generation LLM emits,
 * what POST /api/flow/compile accepts, and what the control-plane MCP package's authoring
 * tools (create_flow / validate_flow_spec) take. Raw ReactFlow JSON (POST /api/flow)
 * stays the internal/advanced surface; FlowSpec is the stable contract external
 * agents author against, and `compileFlowSpec` absorbs the canvas format underneath.
 *
 * This ONE text is shared by the generator's system prompt, the MCP authoring tool
 * descriptions, and the in-app /docs API reference, so the three can never drift.
 * Keep it model-friendly: compact, imperative, no prose padding.
 *
 * For the authoritative audit of which of these DSL capabilities the FlowBuilder UI
 * can currently author (and which still require the generator / POST /api/flow/compile),
 * see docs/features/flowspec-ui-coverage.md (issue #186).
 */

export const FLOWSPEC_DOC = `A FlowSpec is a JSON object describing a FLUJO flow semantically — node keys and edges, no coordinates, no ids, no layout:
{
  "name": "short_flow_name",            // letters/digits/_/- only
  "description": "what the flow does",
  "nodes": [ ... ],
  "edges": [ ... ]
}

NODE TYPES:
- { "key": "unique_key", "type": "start", "label": "...", "prompt": "system-level instructions for the whole flow" }
- { "key": "...", "type": "process", "label": "...", "description": "what this step does",
    "model": "<model id or name from the catalog>",
    "prompt": "instructions for this step",
    "servers": [ { "name": "<server name>", "tools": ["tool_a"] } ],   // optional; omit "tools" to enable all
    "inputMode": "full-history" | "latest-message" | "isolated",       // optional, default full-history. Reshapes ONLY the wire view the model sees (persisted history stays lossless): full-history = the whole assembled context; latest-message = leading system prompt(s) + the most recent EXCHANGE (the last user message + the last assistant response, intermediate turns since the last user message dropped) + this turn's in-flight tool calls/results; isolated = system prompt(s) + isolatedPrompt as a synthetic user message, prior conversation dropped. NOTE: for Claude-subscription models the whole wire history (incl. prior tool calls/results under full-history) is flattened into one text prompt rather than sent as native tool turns
    "systemPromptPolicy": "stable" | "per-turn",                       // process only; stable (default) freezes instructions and adds contextual updates; per-turn refreshes authoritative instructions at each invocation
    "isolatedPrompt": "...",                                            // only with inputMode "isolated"
    "allowCallerPrompt": true | false,                                 // optional, only with inputMode "isolated"; default true — a step that hands off to this isolated step may pass a "prompt" via its handoff tool that overrides "isolatedPrompt". Set false to forbid it
    "outputMode": "full-conversation" | "latest-message",              // optional, default full-conversation; latest-message hides this step's tool calls/results from later steps (they see only its final response)
    "maxTurns": 20,                                                     // optional; per-step cap on agentic tool-loop turns (retry-until-done in ONE node). Unset = model/system default (255)
    "terminalRouting": "tool-free",                                   // optional; sole unconditioned Process -> Finish only. No FLUJO graph tools; engine routes the answer. Native CLI capabilities remain governed by its existing adapter/profile. Absent preserves model-selected handoffs
    "requireApprovalFor": ["tool_a"],                                  // optional; calls to these tools in this step always wait for a person, even if the run did not ask for approval
    "requireApprovalForWrites": true,                                  // optional; the same for every tool in this step that its server does not mark read-only
    "toolLoading": "auto" | "on-demand" | "up-front",               // optional, default auto; on-demand gives the model tool names first and a search_tools tool that loads full descriptions; auto does that once the descriptions would fill a noticeable share of the context window
    "codeMode": "auto" | "on" | "off",                               // optional, default auto (on together with on-demand descriptions); on adds run_tool_script, where the model writes a short JavaScript program that calls the step's tools and only its result returns
    "ultracode": "off" | "when-asked" | "always",                     // optional, default off; offers run_workflow, where the AI writes a short script that runs many helper agents. when-asked: only when the person asks for a workflow or parallel helpers; always: the AI decides per task
    "enableTodoTool": true,                                            // optional, default false; offers the todo tool, a checklist the model keeps up to date and the chat shows as "3 of 7 done"
    "allowQuestion": false,                                            // optional; without it the AI may ask the person a question with a card wherever a person sits in the chat. false: never; true: also in a run nobody watches, which then waits for the answer
    "toolResultLimit": "auto" | "off" | 64,                           // optional; this step's own tool result size limit instead of the workspace setting: "auto" (16 KB to 64 KB, depending on the model's context window), "off" (keep results in full; one over half the context window is still moved) or whole kilobytes (1 to 102400). A bigger result is stored as a run resource and the model sees its start, its end and a flujo://run/ link
    "allowedTools": ["tool_a"],                                        // optional; step-level tool allowlist (independent of servers[].tools)
    "captureVariable": "NAME",                                         // optional; save this step's output into a run variable other steps inject with \${var:NAME}
    "captureKv": "NAME",                                               // optional; ALSO save this step's output to a PERSISTENT cross-run key other steps inject with \${kv:NAME} (see rule 9d)
    "excludeModelPrompt": true|false,                                   // optional; drop the model's base prompt
    "excludeStartNodePrompt": true|false,                              // optional; drop the start node's prompt for this step
    "excludeSystemPrompt": true|false,                                 // optional; drop all of FLUJO's own guidance sections
    "excludeSystemPromptSections": ["workflow"] }                      // optional; drop single sections: basics, workflow, agents, people, flujoTools, storedResults
- { "key": "...", "type": "subflow", "label": "...",
    "flow": "<existing flow name or id>",          // reference exactly ONE existing child flow, OR:
    "subflowSpec": { ...a nested FlowSpec... },     // define exactly ONE new child flow inline (compiled and wired automatically)
    "concurrencyLimit": 4,                          // optional; maximum ACTIVE child jobs, default 4. 1 = sequential; queued jobs are never discarded
    "resultPresentation": "separate" | "joined",  // optional; newly compiled flows default separate (one parent message per lane); joined opts into one combined legacy message
    "inputMode": "full-history" | "latest-message" | "isolated",   // optional, default full-history. DIFFERS from a process node: history modes ALWAYS sanitize the parent transcript first — system messages, tool-result messages, and ANY assistant turn that made tool calls are dropped (only user + prose-only assistant messages survive). full-history = the full sanitized transcript; latest-message = the most recent EXCHANGE of the sanitized transcript (the last user message + the last assistant response after it, intermediate turns dropped); isolated = ignore the parent conversation and send "prompt" as the child's single user message
    "prompt": "default child instruction",         // optional, only with inputMode "isolated"; a handoff's task overrides it for that queued job
    "sessionScope": "per-visit" | "per-run" | "per-key", // optional; a new step gets per-key, a step of an agent you replace keeps what it has; per-visit starts a fresh child on every visit; per-run reuses one child in this parent run; per-key lets the caller pass sessionKey and later follow up in that finished child chat
    "sessionKey": "optional-fixed-key",              // optional with per-key; omit it when the calling Process should choose sessionKey on each handoff
    "captureVariable": "NAME",                     // optional; save the subflow's output into a run variable other steps inject with \${var:NAME}
    "captureResource": "NAME",                     // optional; ALSO save the subflow's output as a tracked run resource (\${res:NAME}, rule 9b)
    "captureKv": "NAME",                           // optional; ALSO save the subflow's output to a PERSISTENT cross-run key (\${kv:NAME}, rule 9d)
    "outputMode": "steps" | "final-only" }
- { "key": "...", "type": "finish" }                              // a finish node is ALWAYS named "Finish Node"; omit "label" (any label you supply is ignored)
- { "key": "...", "type": "signal", "label": "...",                // fire-and-forget event (rule 11): emits {topic, payload} then passes through unchanged
    "topic": "<event topic other flows' triggers listen for>",     // REQUIRED — a signal with no topic emits nothing
    "payloadTemplate": "event body, may use \${var:NAME}" }         // optional; defaults to the node prompt
- { "key": "...", "type": "resource", "label": "...",              // OPTIONAL/advanced (rule 9c): a data artifact shown in the graph
    "server": "<server name>", "uri": "<resource uri>",            // EITHER a static MCP resource…
    "runName": "NAME" }                                            // …OR a run artifact steps produce/consume
- { "key": "...", "type": "static", "label": "...",                // OPTIONAL/advanced (rule 13): injects pre-authored
    "entries": [                                                    //   messages / few-shot examples, then passes through unchanged
      { "kind": "message", "role": "system|user|assistant", "content": "..." },
      { "kind": "modelDecision", "model": "small-model", "captureVariable": "check", "target": "last-user", "question": { "type": "choice|noul|score", "instructions": "what to decide", "criteria": "what counts", "options": { "a": "what a means", "b": "what b means" } }, "onFailure": "fail|continue", "failureValue": "a" },   // a model answers one typed question on the side; the answer goes into a variable as JSON (value, probability, reason, failed) and never into the conversation. noul has no options, score lists its answers lowest first
      { "kind": "humanGate", "text": "what the person decides", "onReject": "stop|continue", "rejectedText": "..." },   // the run waits for a person with no tool involved; rejection stops the run unless onReject is "continue". Route on the result with a condition on this node's edge: "approved" or "tool denied"
      { "kind": "toolCall", "executionMode": "mock|real", "serverName": "...", "toolName": "...", "argumentsJson": "{...}", "result": "...", "captureVariable": "NAME", "resultFormat": "text|json", "onError": "continue|fail", "requireApproval": true, "onReject": "stop|continue", "rejectedText": "..." }
    ],
    "injectOnce": true, "outputTemplate": "\${var:NAME}" }            // optional output selection; omission preserves context-only injection
- { "key": "...", "type": "human", "label": "...",                 // a Human step (rule 14): the run waits until a person answers, then goes on
    "mode": "approval" | "input" | "edit",                         // optional, default approval: yes or no / a few typed answers / change a result before it is used
    "prompt": "what the person decides or fills in",               // REQUIRED; may use \${var:NAME}
    "title": "short title for lists",                              // optional, default the label
    "review": { "source": "last-assistant" | "variable", "variable": "NAME", "format": "text" | "json" },   // optional; what the person sees and, in edit mode, changes. Default the latest assistant message
    "fields": [ { "name": "budget", "label": "...", "type": "text|longText|number|integer|boolean|choice|multiChoice", "required": true, "options": ["a", "b"], "min": 0, "max": 10, "maxLength": 200 } ],   // input mode only, 1 to 20 questions
    "outputVariable": "review",                                    // optional, default review; receives { outcome, value, decisionId, ... }
    "timeoutMinutes": 10080,                                       // optional, 1 minute to 1 year. Without it the step waits until somebody answers
    "onReject": "stop" | "continue", "onTimeout": "stop" | "continue",   // optional, default stop: a no or a time-out ends the run with rejectedText / timedOutText
    "rejectedText": "...", "timedOutText": "..." }

TOP LEVEL (optional): "allowedModels": ["model id or name"] limits this flow and its subflows to these models, checked before every model turn. Only set it when asked to.

EDGES: { "from": "<node key>", "to": "<node key>", "bidirectional": true|false,
         "condition": { "kind": "contains"|"regex"|"equals"|"exists"|"gt"|"gte"|"lt"|"lte", "value": "...", "variable": "name.path",
                        "target": "last-assistant"|"last-message",  // optional, default last-assistant
                        "ignoreCase": true|false, "negate": true|false } }   // condition optional; process, start, static and human edges only

RULES:
1. Exactly ONE start node; at least one finish node reachable from it.
2. Every process node MUST reference a configured model (by id, display name, or name).
3. A process step uses MCP tools ONLY via its "servers" list — never emit nodes of type "mcp".
4. Do not embed \${tool:...} or \${resource:...} references in prompts — tools are wired through "servers".
5. Branching: give a process node multiple outgoing edges; its model decides where to hand off at runtime. "bidirectional": true lets the target hand back to the source (agent <-> agent).
5b. Deterministic routing: give a process node's outgoing edges a "condition" to route WITHOUT the model — the engine takes the first outgoing edge whose predicate matches the last message (default the step's own last assistant message), and a bare (condition-less) edge is the fallback. Use this for reliable data-driven branches (e.g. output contains "FAIL" -> fix step, else -> publish) instead of relying on a small model to emit a handoff. Only process, start, static and human edges may carry a condition. A condition on a start edge, or on a static edge reached before the first process node, runs before any model sees the message and is checked again on every user turn: the flow re-enters at its start node. Start edges test the last user message by default, static edges test the last message. A condition can also test a run variable: "target": "variable", "variable": "status.ok". A dotted path reads into the JSON of a captured value, and the kinds gt, gte, lt, lte and exists are there for this. This lets a static node branch on a tool result with no model. Add "from": "person" (or tool, rule, input, model) to demand where the value came from.

A static node can decide by fixed rules, read after its entries: "rules": [{ "id": "ok", "when": { "all": [{ "kind": "equals", "value": "approved", "variable": "consent", "from": "person" }] }, "outcome": "proceed", "allowTools": ["save_order"] }, { "id": "default", "outcome": "ask_first", "allowTools": [] }]. The first rule that applies is the decision. "when" is a condition or uses all, any and not, and a rule without "when" always applies. Edges test the result with target "variable" and variable "decision.outcome". "allowTools" limits the connected tools later model steps may use. "set" gives literal variables. If no rule applies the run stops with an error, so end with a rule that has no condition. Without any condition on a node, that node keeps model-decided handoff (rule 5). If the model still calls a handoff tool, that wins over the condition.
6. A subflow node references exactly ONE child: EITHER "flow" (an existing flow) OR "subflowSpec" (one inline nested FlowSpec), never both. It may have at most ONE outgoing edge. A nested FlowSpec may itself contain subflow nodes (bounded nesting).
7. Every visit to a subflow is a queue of child jobs, even when the queue contains only one job. A routing model may call the SAME subflow handoff tool any number of times in one response; every call adds one job and may carry a "task" string. A call without "task" uses the subflow's configured input. Results are folded in request order after the complete queue drains.
8. "concurrencyLimit" controls only the maximum number of child jobs running simultaneously. Set it to 1 for sequential execution or above 1 for parallel execution. It NEVER limits the total jobs accepted: extra jobs wait in the queue, and the runtime keeps available worker slots filled until the queue is empty.
8b. Topology determines the handoff after the queue finishes. A terminal subflow invoked from a Process node returns its folded result to that actual invoking Process. If the subflow has an explicit outgoing edge, that successor wins and execution continues there instead of returning to the invoker.
8c. Connecting a subflow also automatically offers call_subflow_* (inline result) and start_subflow_* (background task); no feature flag or invocation-mode setting is needed. For ongoing collaboration prefer start_subflow_*: the parent and child can use subflow_list, subflow_send_message, and subflow_wait to exchange progress, corrections and questions. A child addresses its parent with target "parent". Synchronous handoffs and inline calls wait for the child to return; the parent can answer during background work. Task completion is reported automatically, and a finishing parent stays available while its workers run.
9. Named variables (scratchpad): a step can save its output with "captureVariable": "NAME" (process or subflow) and any LATER step injects it with \${var:NAME} inside its "prompt" / "isolatedPrompt" / subflow prompt. This survives "latest-message"/"isolated" scoping, unlike conversation history — use it to carry a todo list, a file path, a diff, or a captured result across steps that don't share history. \${var:NAME} is run-scoped and plaintext; it is DISTINCT from \${global:VAR} (configured secrets/config, resolved only for tool args). Capture a subflow's output on the PARENT subflow node — a variable set inside a child flow is not visible to the parent.
9b. Run resources (tracked data): a SUBFLOW may use "captureResource": "NAME" because its folded child output is a concrete result. A PROCESS must use an explicit Resource node: process→resource arms write_resource so the process writes the full artifact; resource→process injects it into a reader with \${res:NAME}. Do not put passive captureResource on a process node. Large or binary MCP tool results are auto-captured as run resources without any spec field.
9c. Resource nodes are OPTIONAL/advanced — most flows should use conversation history. Resource edges are data wiring, not flow control: they never carry conditions and do not count as a step's successor.
9d. Persistent state (cross-run): "captureKv": "NAME" (process or subflow) saves the step's output to a PERSISTENT key-value store that SURVIVES ACROSS RUNS, injected by any step with \${kv:NAME}. Unlike \${var:} / \${res:} (discarded when the run ends), \${kv:} is what a long-lived SCHEDULED flow uses to carry a loop counter, a pagination cursor, a last-seen id, or a flag to its NEXT run. By default a key lives on the flow's FOLDER board (flows in the same folder share it); prefix the name to change scope: "flow/NAME" (this flow only) or "global/NAME" (whole instance). Plaintext, never secrets (distinct from \${global:VAR}). A model can also read/update a key mid-run via the built-in "flujo" server's kv_get / kv_set tools.
10. Keep flows minimal — only the steps the task needs. Write clear, specific prompts and labels; fill "description" on process nodes.
11. Signals (fire-and-forget events): a "signal" node is a deterministic pass-through that, when the path reaches it, emits an event {topic, payload} onto the flow-run event bus and then continues to its successor unchanged (it never calls a model or touches the conversation). Use it when the flow should notify or kick off ANOTHER flow mid-run — a flow-event trigger configured elsewhere listens for the same "topic" (e.g. "when the review finds blockers, emit a review-blocked signal"). Always give it a "topic" (a signal with no topic emits nothing); "payloadTemplate" is the optional event body and may inject \${var:NAME}. Make emission conditional by putting a conditioned edge (rule 5b) INTO the signal node.
12. Input vs output modes are two DISTINCT axes whose value names differ per node type (issue #152 clarification). inputMode ("full-history" | "latest-message" | "isolated") controls what a step RECEIVES and exists on BOTH process and subflow nodes, but they behave differently: a process node keeps the current turn's in-flight tool calls/results, while a subflow node ALWAYS strips system/tool-result/tool-call turns from the parent transcript in every history mode (see the inputMode notes above). "latest-message" means the last user message plus the last settled assistant response after it, with the current in-flight tool tail retained for Process nodes. outputMode controls what LATER steps see of a step's work and is a SEPARATE enum per node type: a process node uses "full-conversation" | "latest-message" (latest-message hides this step's tool exchange from later steps), a subflow node uses "steps" | "final-only" (live-view folding only). Common word traps: "last-message" = inputMode latest-message; "full-conversation" is a process outputMode value, NOT an input mode. A subflow's final answer is always injected back into the parent transcript regardless of outputMode.
13. Static conversation sequence: a "static" node injects authored "entries" in order and continues through its successor. Prefer a process node's "prompt" for ordinary instructions. A "message" adds one system/user/assistant turn. A "toolCall" adds a paired assistant tool call and tool result; "argumentsJson" must be valid JSON. Missing/"mock" executionMode injects the authored result. "real" executes serverName/toolName and requires the server/tool in "servers" (the compiler derives attachments from real entries). Several calls for one server share one MCP node. "injectOnce": true injects entries once per logical run. Tool entries can captureVariable with resultFormat "text" (MCP text blocks) or "json" (structured protocol payload, binary data omitted). A static node's optional outputTemplate selects captures with \${var:NAME} and exports an assistant output, enabling Start → Static → Finish without a model. Omission preserves context-only behavior. For real calls, onError "continue" (default) retains error context; "fail" stops on MCP isError: true or service failure, never on arbitrary exitCode/stdout/stderr. Fail on a mock or an unknown policy is invalid; Static has no error branch. An empty static node injects no entries but can still resolve outputTemplate.
14. Human step: a "human" node stops the run until a person answers and never calls a model or a tool, so it takes no "servers". Nothing before it runs again. Approve or submit goes on to the next step. A no or a time-out ends the run unless "onReject" / "onTimeout" is "continue"; then route on the answer with conditions on the node's edges: { "kind": "equals", "value": "approved", "target": "variable", "variable": "review.outcome", "from": "person" } (outcomes: approved, rejected, submitted, declined, timed_out). Later steps read the answer with \${var:review.value}. Use it before anything that must not happen without a person's yes, such as sending, paying or deleting.

COMPATIBILITY: the compiler/runtime can still read legacy fan-out, map-over-list, authored-brief, join, and fail-fast fields from saved FlowSpecs. Do not emit those fields in new FlowSpecs; author one child flow and let repeated handoff calls form the job queue.`;
