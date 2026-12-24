# Interface colours, shadows and type sizes come from the theme

Local colour, shadow and font-size values made pages drift apart and could
break contrast in one colour scheme. Components use the values of the theme
(`src/frontend/utils/paletteTokens.ts` and the same values in
`src/app/globals.css`; a test compares the two).

The rule finds colours and gradients anywhere in the value of a colour, border,
outline, background or fill property, and raw shadows and font sizes. It reads
conditions, responsive values and template strings. Values that come from a
constant or a CSS file are not seen.

For the parts no rule can judge:
- `text.disabled` (`--text-3`) has enough contrast only on the page and on
  raised surfaces. On the side bar, sunken or selected surfaces use
  `text.secondary`.
- Buttons are filled violet, outlined or plain. `color="error"` on a button is
  ignored on purpose: the words of the button and its question say what is lost.

Enforced by:
- `flujo/no-raw-colour-in-ui`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `__tests__/frontend/themeContrast.test.ts`
