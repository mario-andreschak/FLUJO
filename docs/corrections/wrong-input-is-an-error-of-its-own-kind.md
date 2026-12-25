# What the caller sent wrong is an error of its own kind, never guessed from words

The route that starts a meeting searched the words of an error to find out whether the
caller was wrong. "openingPrompt is required" was not among them, so a program that
forgot the first question got "Failed to create meeting." with status 500, and an error
of the disk with "invalid" in it was the caller's fault. The check of the input throws
`MeetingInputError`, whose message names the field, and the route answers it with 400.

Enforced by:
- `MeetingInputError` in `src/backend/execution/meeting/meetingAccess.ts`
- `__tests__/meetings/meetingInput.test.ts`
