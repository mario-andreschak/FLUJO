# How much guidance FLUJO gives a model

FLUJO adds a short part of its own to every AI step's instructions (see
[What FLUJO tells the AI](system-prompt.md)). A few of its lines were added
after small models failed in real runs (#1190, #1191), for example "Answer the
current user request, then stop". Strong models may not need them, and the
lines can hold them back on long tasks.

So each model gets one of two **guidance levels**:

- **Full**: FLUJO's text as it has always been, word for word.
- **Light**: the same, without the lines added for small models.

At Light, a chat goal's turn message is one plain instruction instead of
"take the next step and check what it did" every round, once every step of
the chat uses Light. The GOAL ACHIEVED and GOAL BLOCKED lines stay the same.
A Persona's goal round leaves out its generic opening and the repeated "verify"
once every AI step of every Behavior of the Persona gets Light; the goal,
success criteria, completion policy, task list and the lines about owner
choices, repeating work and asking a person stay word for word.

Your own instructions, approvals, safety boundaries, tool texts and limits are
the same at both levels.

## Who gets which level

FLUJO decides automatically, and the first rule that matches wins:

1. **Your choice** in the model's settings: Automatic (the default), Full or
   Light. Choose Light to try it on a model nobody measured yet.
2. **A fallback policy** gets its own choice, else the level of its most
   careful model: if any model in it gets Full, the policy gets Full.
3. **A server you run** (Ollama, LiteLLM, LM Studio, vLLM or another address
   on an OpenAI-compatible connection) gets Full, because the same name can be
   a small, shrunk build there.
4. **Small or fast models** (names with `haiku`, `luna`, `mini`, `nano`,
   `flash-lite` or `:free`, or a size up to about 70B such as `8b`) get Full,
   unless that family was measured on its own.
5. **Measured models** get Light: a measuring round showed that the model
   family does as well with Light on that route, including the test that
   stops FLUJO in the middle of a task and checks it carries on correctly.
   Below the lowest Effort measured, the model gets Full.
6. **A newer version of a measured family** on the same route (for example
   claude-opus-6 after Opus 5.5) gets Light too, and the monthly check
   measures it.
   A generation's smallest model covers its larger siblings: once Haiku 5.5
   holds up with Light on a route, Sonnet 5.5 and Opus 5.5 on that route get
   Light too (and GPT-6 Luna covers Terra and Sol). The small models are where
   the old failures happened, so they are the harder test.
7. **Everything else** gets Full.

Until the first measuring round is recorded, every model gets Full.

## When a change takes effect

A step keeps the instructions it started a conversation with, so the AI
provider can keep reusing them (prompt caching). The level is saved with
them. They are built again when the step's model changes or its level drops
to Full; a change to Light starts with the next chat or Persona Activity.
Conversations from before guidance levels count as Full.
