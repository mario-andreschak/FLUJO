# Nine o'clock is nine o'clock where the person is

FLUJO may run on a server or in a container with another clock. A time somebody says in a
chat or chooses on a page belongs to the time zone of that person: the page and the chat
send it along, and it is kept with the automation. The clock of the computer FLUJO runs
on counts only when nobody said where they are. A text names the time zone only when it
is not the one of the person who reads it.

Enforced by:
- `__tests__/scheduler/madeInAChat.test.ts`
- `__tests__/frontend/automations/automationText.test.ts`
