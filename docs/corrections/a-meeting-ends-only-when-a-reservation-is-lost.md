# A meeting ends because of a reservation only when that reservation is really lost: taken over, run out, or its Persona cannot work any more

Any error inside a guarded save, and one failed renewal, used to end the whole
meeting, also when the disk was full or a file was busy for a moment. Now such
an error goes to its caller, and a failed renewal is tried again until the
reservation has run out. Something that is held for a time and renewed uses
`startReservationHeartbeat` instead of its own timer.

Enforced by:
- `__tests__/meetings/personaReservations.test.ts`
- `__tests__/meetings/MeetingEngine.test.ts`
- `startReservationHeartbeat` in `src/backend/execution/meeting/reservationHeartbeat.ts`
