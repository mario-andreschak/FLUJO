# Every text can be read, in the language in which it is longest

Labels that fit in English were cut in other languages: on a phone the setting
"Minuten ohne Fortschritt, bevor ein Helfer neu startet" ended in the middle.
Nobody saw it, because the browser checks looked at a few pages in one
language.

Now one check opens every page of its list at 1440, 1024 and 390 px, once in
German and once with each text in the language in which it is longest. With the
longest texts it also presses, at 1024 and 390 px, every button that leads to a
sheet, a menu or another view. It prints the buttons it could not press. It
fails when a text is cut, sticks out of its place or of the window, or does not
fit in its field. A name that `CutText` shortens passes, because the whole name
comes with the pointer.

A new page belongs into the list of addresses in the check. When a text does not
fit, give it room to wrap or say it with fewer words. Only a name a person chose
may be shortened: the names FLUJO gives a step have room also two ways deep on a
small laptop, and a state such as "Not saved yet" keeps its place beside the name
of the page, so nothing moves when it comes.

Verified by:
- `e2e/features/every-text-fits.spec.ts`, which the full check runs on every screen
- `e2e/features/agents.spec.mjs` for the names of steps
