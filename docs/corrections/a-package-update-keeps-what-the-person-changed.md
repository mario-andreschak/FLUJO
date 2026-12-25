# Updating a package keeps what the person changed

An update used to save the automations, apps and AIs of a package as the package
has them, and the time, address or value a person had set was gone. An update now
goes through `takeOver` with three states: what the package had set before, what it
sets now, and what is saved here. Only what the package itself changed is taken
over. Where both changed the same setting, or nobody knows how the package had set
it, the person's stays, and the result says so with "Take the package's" beside it.

Whatever an install writes into a part that can be there already is handed to
`PackageChanges.remember`, or the next update cannot tell who changed what. Values
typed for the install are never written into that record.

Enforced by:
- `__tests__/packages/keepChanges.test.ts`
- `__tests__/packages/installPackage.test.ts`
