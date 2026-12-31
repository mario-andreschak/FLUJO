# Updating a package keeps what the person changed

An update used to save the automations, apps and AIs of a package as the package
has them, and the time, address or value a person had set was gone. An update now
goes through `takeOver` with three states: what the package had set before, what it
sets now, and what is saved here. Only what the package itself changed is taken
over. Where both changed the same setting, or nobody knows how the package had set
it, the person's stays, and the result says so with "Take the package's" beside it.

Settings that only work together stay or change together (`Together` in
`keepChanges.ts`): the program of an app, and which AI an AI model is. Merged one by
one, the new command would start with the arguments of the old one.

The person's own value lies only in the record of the package once the package's was
taken. So that record is changed only through `changeInstallRecords`, which reads it
anew right before it writes.

Whatever an install writes into a part that can be there already is handed to
`PackageChanges.remember`, or the next update cannot tell who changed what. Values
typed for the install are never written into that record.

Agents were still replaced by an update. They go through `savePackagedFlow`: the agent
is saved as the package has it and stays as a version, then the person's changes are
merged into it with `mergeFlows`. The record of the package notes only when that first
state was saved (`agentsSavedAt`), because an agent can hold values typed for the
install.

Enforced by:
- `__tests__/packages/keepChanges.test.ts`
- `__tests__/packages/packageAgentsStay.test.ts`
- `__tests__/packages/installPackage.test.ts`
