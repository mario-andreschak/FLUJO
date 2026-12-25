# Looking at a meeting never changes it, and its date is that of the last thing that happened in it

Opening a finished meeting brought its record in line with its events and saved it
again, also when nothing was different, and every save wrote the time of now. So a
meeting from October stood on top of the list with today's date because somebody had
read it. The date now comes from the newest event, whoever saves and why, and a save
without anything new writes nothing.

Enforced by:
- `saveMeeting` in `src/backend/services/meetings/store.ts`
- `__tests__/meetings/meetingDates.test.ts`
