# A lesson the next run must remember becomes a check, not a memory note, a PR comment or a "next time" line

On Nov 29 2026 a Dependabot run turned down unpdf 2 because it needs Node 24, then wrote "check engines" into its memory notes. Only an agent that happened to read the note would catch the next one; `npm run check:dependency-engines` now catches it for everyone.

Prose: whether a lesson can be checked by a program needs judgment. Claude sessions in this repository get a reminder from `.claude/hooks/lesson-to-check.mjs` each time they write a memory note.
