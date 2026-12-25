# Agents saved by older versions

An agent saved, exported or backed up by an older FLUJO opens, runs and imports
in this one. Nothing has to be converted by hand.

- FLUJO reads it in today's form (`inTodaysForm` in
  `src/shared/utils/savedAgentForm.ts`): every step that calls another agent
  names its memory, and the switch "one after the other" of a list became
  "1 at once".
- The file stays as it was until the agent is saved the next time. The original
  is then kept under Versions.
- Immutable copies, such as the chosen version of an agent with memory, stay
  untouched. The engine reads them in today's form when they run, so their hash
  still says whether someone edited the agent.
- One thing is different: a step that gave a helper several jobs and was saved
  with one joined answer (`resultPresentation: 'joined'`) now writes one message
  per job. The next step still gets all of them, also when it asks only for the
  latest message, and so does whoever asked the agent when it ends there.
- Settings that no longer do anything stay in the file and are ignored, because
  taking them out would look like an edit: `resultPresentation`, `allowCallerFanout` and `invocationMode` (an
  AI can always give a helper several jobs, wait for it or let it work in the
  background) and `env` on an app step (values belong to the app itself).

`parallelSubflowIds`, `parallelSubflowIdsVar`, `mapOverList` and
`spawnBriefs` are not old forms of one another. They say which agents do the
work, take that list from a variable, give one agent a job for every item, and
give one agent a fixed list of jobs. All of them feed the same queue, whose
`concurrencyLimit` says how many jobs run at once.
