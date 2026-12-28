# A text names only buttons, fields and pages that exist

"Give the automation the same name under “When another agent says so”" sent
people to a choice that was called "When another agent is done". The choice had
been renamed, the text that points to it had not, in all seven languages.

A text that sends people somewhere takes the name from the row that is shown
there: `t('agentEdit.signal.name.help', { choice: t('automations.form.when.flow-event') })`.

Every name in quote marks has to be a text of the same language. What people
type, pages of somebody else and examples stand in the list `FROM_ELSEWHERE` of
the test.

Enforced by:
- `__tests__/i18n/quotedNamesExist.test.ts`
