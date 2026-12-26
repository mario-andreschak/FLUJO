# "Copied" stands there only when the person has the text

At an address without https "Copy link" said "Link copied" while the phone still
held the old text: an open menu took the focus back from the marked field, and
the browser answers "done" also when it copied nothing. `copyText` counts only
the moment in which the browser took the text. When it does not, the text
appears on the page, marked, to be copied by hand. Nothing else in FLUJO copies.

Enforced by: `flujo/copy-through-helper`, `__tests__/frontend/components/copyText.test.tsx`
