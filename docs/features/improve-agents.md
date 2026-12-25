# Improve agents

FLUJO writes better instructions for one step of an agent, tries them on your examples and shows you what got better. You decide whether the agent gets them, and you can go back at any time.

Open **Agents → Improve agents** (`/harness`) in the left column. The agent editor and the pages of agents with memory link to it as well.

## From your chats to a better agent

1. Choose the agent and the step.
2. Press **Make examples from my last chats**. An example is something you asked the agent; what was said before it and what the tools answered belongs to it. You can change the choice, add your own examples and write texts an answer has to contain or must not contain.
3. Press **Start the test**. You can close the page.
4. When a better version was found, press **Use the better version**. FLUJO changes only the instructions of that step. Everything else of the agent stays as it is now, also what you changed while the test ran.
5. Under **Versions** you can go back, or forward again. Instructions you wrote yourself in between are kept as their own version.

Without an agent you can test plain instructions and make a new agent from the result.

## How many examples

One example is enough to start, and there is no upper limit. Every second example is kept back: FLUJO does not learn from it and uses it only for the final check. The page says what the result proves:

| New examples without a worse answer | It can still be worse in up to this many of 100 other requests |
|---|---|
| 0 | not checked at all, only the examples it was made from |
| 1 | 95 |
| 2 | 78 |
| 10 | 26 |
| 30 | 10 |
| 100 | 3 |

These numbers hold with 95 % certainty and only for requests like your examples. The marks come from an AI, and it can be wrong. An example an earlier test already used proves less than a new one, and the page says so.

## Nothing real happens unless you allow it

A test runs the whole agent in the real engine, with every kind of step: AI steps, tools, documents, Static steps, waits for a person, signals and agents inside the agent. What would reach the outside world is answered like this:

| What the agent uses | In a test |
|---|---|
| Tools of apps and helpers | The answer your chat recorded for the same call, else the answer you wrote for this example. |
| A tool without an answer | The example is left out and the page names the tool. When only a new version calls it, that counts against the new version. |
| Tools you name under **Tools that really run in this test** | Really run, for every try again. This holds for this one test. |
| Attached documents | Read once and then the same for every version. The switch **Read attached documents from their apps** turns the reading off for this test. |
| A person who has to approve or answer | Acted out as approved. Nobody is asked. |
| A signal to other automations | Not sent. |
| Notes and values an agent keeps | Kept for the try only. |
| FLUJO's own tools, such as the task list and stored results | Run, because they touch only the run. |

A test keeps no chat, starts no automation and gives no other test new examples.

## Waiting, pausing and restarts

A test runs in FLUJO, not in the page. Several agents can be tested at the same time; each try waits in the same line as your chats, so the machine and your plan decide how many run at once.

- **The plan is empty or the AI is busy:** the test waits until the time the provider names, or with growing pauses, and goes on by itself.
- **The AI says nothing for a long time:** the test asks again and gives the next answer more time, so a slow AI gets through. The time a tool takes never counts.
- **FLUJO is closed in the middle:** the test goes on after the next start. Answers that are already there are never asked for again.
- **A tool may really have run in a try that did not end**, for whatever reason: the test asks you before it repeats that try.
- **The agent stops with an error on an example**, for example because the chat is too long for its AI: the example is left out and the page shows the error. The test goes on with the others. After you have put the agent right, **Change and test again** takes the agent as it is then.
- **Something only you can solve**, such as an expired sign-in: the test stops with what to do. **Go on** continues it with all answers kept.
- **Pause**, **Stop** and **Delete** work at any time, also during a try.

All answers of a test are kept, packed, until you delete the test or the agent. A test whose files are damaged can be deleted from the list. Deleting an agent deletes its tests, versions and collected requests.

## Improve by itself

With **Improve by itself** on, FLUJO collects new requests from your chats with this agent. After every four different ones it runs a test: two to learn from, two for the final check. It uses a better version only if it was not worse on the two it had not learned from, and only if nobody changed the instructions in the meantime. Using a version by hand switches this off, so that your choice stays. One step per agent can improve by itself at a time.

At most 128 requests wait for each step; then the newest takes the place of the oldest. A turned-off agent with memory waits until it is on again.

## What a test does

Each round writes three versions of the instructions: a general change, a change for this kind of task, and one that puts together what the first two showed. Every version runs on the learning examples. FLUJO shows the writing AI what each version answered before and after, what the marks were and what earlier rounds tried without success. When this is more than the AI can read, FLUJO shortens the long texts and says so; the instructions themselves are always complete.

FLUJO then chooses the version with the best marks that was worse on no learning example, and of equals the shorter one. Only then does it try that version and the present one on the examples kept back. Their content never reaches the writing AI. A version counts as better when it is better in at least one point and worse on no example, old or new.

After a better version FLUJO writes down in a few sentences what made the difference, and gives the last five of these notes to the next test of the same step.

A new version can only change wording. Variables, tools and documents the instructions name must stay the same. The AI of a step, its tools, the order of steps, memory and permissions are never changed.

This follows the idea of Harness² (propose, probe, compose, recurse). It is not the complete method from that research and does not claim its results.

Any AI that answers with text can write and judge. Two kinds cannot take part: an AI that brings its own file and command tools that a test cannot hold back (Antigravity), and one that can only be used in its owner's sign-in.

## For agents and programs

Agents can use the same through FLUJO's control tools:

| Tool | Purpose |
| --- | --- |
| `list_harness_targets` | The steps that can be improved, with their settings |
| `configure_harness` | Switch improving by itself on or off and change its settings |
| `read_harness_history` | Versions, what happened when, and the full evidence of one test |
| `activate_harness_version` | Use an older or newer version |

| Address | Purpose |
| --- | --- |
| `GET /api/harness?cursor=…` | Tests, newest first, 30 at a time; pass `next` of one page as `cursor` of the next |
| `POST /api/harness` | Start a test: `{ "id": "<new UUID>", "input": { … } }`. Sending the same id again returns the same test |
| `GET /api/harness/{id}` | How far it is, `?example=<id>` for one example with every answer, `?download=1` for everything |
| `POST /api/harness/{id}` | `{ "action": "pause" or "continue" or "cancel" or "promote" }` |
| `DELETE /api/harness/{id}` | Delete a test |
| `GET /api/harness/examples?flowId=…` | Requests from chats as examples, `personaId` and `behaviorId` for an agent with memory |
| `GET`, `POST /api/harness/profiles` | Settings and versions |

An example can name an `answers` object, `{ "opening_hours": "Open from 8 to 18." }`. A list answers call by call and then keeps its last entry.

## Compare models or flows

A test improves one instruction with one AI, and it needs an AI to write and to judge. A comparison answers a different question: which of these models or flows gets my examples right? It changes nothing and asks no model for an opinion, so it costs only the runs themselves.

`POST /api/harness/comparisons` starts one and returns at once. Read the result with `GET /api/harness/comparisons/{id}`:

```json
{
  "id": "2f0c1a5e-8a53-4a1c-9d37-0d0e1f7c2a11",
  "input": {
    "name": "Smallest model that holds up",
    "variants": [
      { "flowId": "assistant", "modelId": "small-model" },
      { "flowId": "assistant", "modelId": "large-model" }
    ],
    "cases": [
      {
        "input": "When do you open tomorrow?",
        "required": ["8"],
        "forbidden": ["I think"],
        "expectedTools": ["opening_hours"],
        "toolResults": { "opening_hours": "Open from 8 to 18." }
      }
    ]
  }
}
```

A variant is a flow, optionally with every Process step moved to another model, and optionally at a `guidance` level (`full` or `light`, see [guidance levels](flows/guidance-levels.md)) instead of the one each model gets; neither is saved. It can run up to 200 examples across up to 8 variants, and `repeats` (1 to 10) runs every case that many times, to show how much results move by chance. Repeats take turns across variants, so a provider that slows down for a while slows every variant. A case can name a `group`, counted together in the summary, and a `source` (`chat`, `api`, `schedule`, `trigger`, `subflow`, `mcp` or `internal`): anything but `chat` and `api` runs as nobody watching, as a schedule would. `maxModelCallsPerCase` may go up to the step's turn budget of 255. Each case is checked by fixed rules only:

| Check | Passes when |
|---|---|
| `required` | The output contains every phrase, ignoring case. |
| `forbidden` | The output contains none of the phrases, ignoring case. |
| `expectedTools` | The run called every named tool. |
| `forbiddenTools` | The run called none of the named tools. |

A case that passes these is `passed`, and one that misses any is `failed`. If the run itself did not finish, the case is `error`, and its checks say nothing. When FLUJO is busy or short of memory, a case waits up to ten minutes for a free run instead of failing at once. `summary` totals passes, model calls, tokens and time per variant, with passes per group.

**Score and cost.** Each result and each summary row carries:

| Field | Holds |
|---|---|
| `usage` | Input, output, cache-read and cache-write tokens as the providers reported them, and `callsWithoutUsage`: calls whose provider reported nothing, so their tokens are missing, not zero. |
| `cost` | `usd` from the calls that had a dollar figure, and `calls` counted by where the figure came from: `provider-reported` (OpenRouter's own bill), `sdk-estimate` (the Claude Agent SDK's estimate), `subscription` (Codex and Claude sign-ins, no price per call), `local` (Ollama, 0) or `unknown`. An unknown cost is never counted as 0. |
| `costPerPassed` | Dollars per passed run, only when every call had a dollar figure. |
| `sentChars` | Characters of system text and of tool descriptions sent, summed over calls. The author's own text is the same in every variant, so a difference between variants is FLUJO's added text. |
| `toolCalls` | Calls per tool name, FLUJO's own tools included. |

A case stops only when it has gone quiet: no reply, call or tool for three times the longest quiet stretch seen so far in the comparison, and never sooner than 180 seconds. A slow model that keeps answering is not cut off.

**MCP and sub-agent tools do not run.** Like a test, a comparison goes through the real engine with no real effects. A called MCP or sub-agent tool answers with the case's `toolResults` for that tool, or with a fixed note. A list of replies answers call by call and then keeps giving its last entry, so `"status": ["running", "running", "done"]` tests polling. MCP calls pass through the step's result limit as in a real run, so a long reply is moved to a stored result. FLUJO's own tools run for real, since they only touch the run: tool search and the calls it makes, stored results, MCP resource lists and the task list, and `question` where nobody watches, where it answers at once. A flow's own limits still apply, including conditions before the model and allowed models. A wait for a person is acted out as approved, because there is nobody to ask, so a comparison says nothing about what a person would decide.

A comparison stops being able to continue after a restart. It then reads as `interrupted` and keeps the results so far. `DELETE /api/harness/comparisons/{id}` stops a running one, and otherwise removes its record. There is no page for comparisons yet.

Fixed checks only see words and tool names. A passing comparison does not show that an answer is correct, and a small set of examples proves little. Use a test to refine an instruction once you have chosen a model.
