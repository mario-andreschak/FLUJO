# What a window holds is new each time it opens

A window or sheet that closes stays on the screen until its animation is over, with everything typed into it. Opened again
in that moment, for example with Enter on the button that has the keyboard cursor again, it showed the old form: a second
note stood in the form of the first one, whose button was off. `Sheet` and `Question` therefore put their content into
`NewEachTime`.

For somebody who asked their computer for less motion a window is gone when it closes. Page tests are such a person, so
that no step of a test meets a window that still fades away; a test about the fading itself asks for it with
`stubMatchMedia(…, { withMotion: true })`.

Enforced by:
- `__tests__/frontend/components/uiFoundation.test.tsx`
- `NewEachTime` in `src/frontend/components/ui/Sheet.tsx` and `src/frontend/components/ui/Question.tsx`
