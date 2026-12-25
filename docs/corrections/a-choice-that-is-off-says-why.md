# A choice that is off says why

The menu of a machine left out what it could not do at the moment, so a person
looked for "Put to sleep" and found nothing. Leave a choice out only when it
makes no sense for this thing. When something else has to change first, give the
item of `MoreMenu` its reason with `why`, and it stays in the menu.

Enforced by:
- `MoreMenuItem` in `src/frontend/components/ui/MoreMenu.tsx`
- `__tests__/frontend/components/Fleet/MachineDetails.test.tsx`
