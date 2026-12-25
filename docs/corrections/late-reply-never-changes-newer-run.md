# The answer to a request never changes what a chat shows of its run: only the numbered words of the server do

The same race came back three times. A late tool-approval reply brought an
answered card back (#1284). The final reply of a run started before the
debugger was armed disarmed it (#577). Then the Reject reply of the last run
landed after the person armed the debugger and sent the next question, and
closed the debugger the new run paused in (#1451). The page no longer builds its
picture from replies. Every change of a chat has a number, and an older one than
what is shown is left out, whichever way it came. Do not put the answer of a
request into the store, except one that carries such a number.

Enforced by:
- `__tests__/frontend/components/chatStore/following.test.ts`
- `__tests__/frontend/components/chatStore/everyOrder.property.test.ts`
