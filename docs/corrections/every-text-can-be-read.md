# Every text can be read, in the language in which it is longest

Labels that fit in English were cut in other languages: on a phone the setting
"Minuten ohne Fortschritt, bevor ein Helfer neu startet" ended in the middle.
Nobody saw it, because the browser checks looked at a few pages in one
language.

Now one check opens every page and presses every button that leads to a sheet, a
menu or another view, at 1440, 1024 and 390 px. For it, each text of FLUJO
comes in the language in which it is longest. It fails when a text is cut,
sticks out of its place or of the window, or does not fit in its field. A name
that `CutText` shortens passes, because the whole name comes with the pointer.

A new page belongs into the list of addresses in the check. When a text does not
fit, give it room to wrap or say it with fewer words.

Verified by:
- `e2e/features/every-text-fits.spec.ts`, which the full check runs on every screen
