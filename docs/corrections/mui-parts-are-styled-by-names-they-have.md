# Styles aim only at class names MUI gives its parts

A style for a class name MUI no longer has is silently ignored. After an
upgrade the theme still named `.MuiAlert-standardWarning`, so every notice in
the dark look stood on nearly black ground, and every search field had a wide
gap after its icon. Take the name from the part's own list, for example
`alertClasses.colorWarning` is `.MuiAlert-colorWarning`.

Enforced by:
- `__tests__/frontend/partsClassNames.test.ts`
