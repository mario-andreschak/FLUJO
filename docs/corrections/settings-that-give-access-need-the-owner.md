# In a team workspace, settings that decide who and what gets access need the owner or an admin

Members may change the settings, and all settings are one record. A new setting
that widens which folders, models or networks can be reached joins
`settingsReach`; every other setting stays open to members.

Enforced by:
- `__tests__/accounts/teamMatrix.test.ts`
- `settingsReach` in `src/backend/services/accounts/settingsReach.ts`
