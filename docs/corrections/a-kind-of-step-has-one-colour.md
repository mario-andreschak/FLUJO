# A kind of step has one colour and one sign everywhere

The map was all grey, so nobody saw at a glance what is an AI, an app or a
question to a person. Colours and signs now come from `stepColors` and
`StepIcon` in `stepLook.tsx`: on the map, in its small overview, in the list, in
menus and above the settings. What belongs to a step has the line of its kind,
and the ways after a person have the colour of the answer (`useWayColors`).

Enforced by:
- `__tests__/frontend/stepColors.test.ts`
