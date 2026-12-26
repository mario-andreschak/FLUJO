# A field has its label above it, and comes from ui/Field.tsx

Forty files made their own `TextField`. Its label starts inside the frame, moves
up when somebody types and is cut where it is longer than the field, so the same
form looked different on every page. `Field` puts the label above in full, with
help and errors below. A search says `type="search"`; a field whose name stands
beside it already says `isLabelHidden`.

A form ends with `MainButton` at the left edge of its fields. Amber
(`Alert severity="warning"`) is for what needs the person, never for an
explanation of the form.

Enforced by:
- `flujo/field-with-label-above`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
