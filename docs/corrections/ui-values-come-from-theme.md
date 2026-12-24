# Interface colours, shadows and type sizes come from the theme

Local colour, shadow and font-size values made pages drift apart and could
break contrast in one colour scheme. Components now use semantic values from
the theme. Raw colour, shadow and font-size values in interface styles are
rejected.

Enforced by:
- `flujo/no-raw-colour-in-ui`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
