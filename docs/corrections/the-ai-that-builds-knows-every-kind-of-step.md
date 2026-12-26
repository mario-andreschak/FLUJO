# The AI that builds an agent knows every kind of step the person can add

"Build it" could only make AI steps, because its tools had a list of their own.
It left out the question to the person and did not say so. The kinds are listed
once in `src/shared/types/flow/stepKinds.ts`; the list of the editor and the
tools of the building AI are both made from it, and a new kind does not compile
until it is described for both. What the AI cannot do it names with
`leave_to_person`.

Enforced by:
- `STEPS_TO_BUILD` in `src/backend/services/flow/stepsToBuild.ts`
- `__tests__/flow/visualGeneration.test.ts`
