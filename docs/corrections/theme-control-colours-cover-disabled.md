# A theme colour rule that outranks MUI's disabled look also sets one

Some rules in `src/frontend/utils/muiTheme.ts` win over MUI's own greying of
switched-off controls:

- A rule aimed at one kind of control, like
  `'&.MuiButton-contained.MuiButton-colorPrimary'`, carries more class names than
  MUI's `&.Mui-disabled` rule.
- A hover or checked rule that colours another part, like
  `'&.Mui-checked + .MuiSwitch-track'`, comes later than MUI's equally specific
  disabled rule.

Switched-off main buttons kept their purple fill, white text and shadow and
looked clickable, for example **Step next** during a debugger step (#1650).
Switched-off switches that were on kept a bright purple track, and hovering a
switched-off text field turned its border purple.

Give each such rule an `'&.Mui-disabled'` rule that sets the same properties:
colours from `theme.palette.action` (`disabled`, `disabledBackground`), and
`'none'` or `'transparent'` for the rest. Or write its selector with
`:not(.Mui-disabled)`.

Enforced by:
- `__tests__/frontend/themeDisabledStates.test.ts`
