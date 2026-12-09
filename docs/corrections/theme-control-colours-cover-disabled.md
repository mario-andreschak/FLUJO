# A theme colour rule for one kind of control also sets its disabled look

A rule in `src/frontend/utils/muiTheme.ts` aimed at one kind of control, like
`'&.MuiButton-contained.MuiButton-colorPrimary'`, carries more class names than
MUI's own `&.Mui-disabled` greying, so it wins. Switched-off main buttons kept
their purple fill, white text and shadow and looked clickable, for example
**Step next** during a debugger step (#1650). Every such rule that sets
`color`, `backgroundColor`, `backgroundImage`, `boxShadow` or `borderColor`
gets an `'&.Mui-disabled'` block that sets the same properties: the colours
from `theme.palette.action` (`disabled`, `disabledBackground`), and `'none'` or
`'transparent'` for the rest.

Enforced by:
- `__tests__/frontend/themeDisabledStates.test.ts`
