# A tool says on which machine it runs, and a page promises only the apps an AI really gets

An AI of another machine read of every tool "Runs on Desk PC", also of an app
of a third machine, so "write it on the laptop" landed on another computer. The
place now comes from the relay the app points at (`sayWhereToolsRun`), never
from who asks. The folder list of a chat had promised such an AI the apps of
this computer, but only apps chosen for the chat travel to it
(`synthesizeQuickChatFlow`): the page asks the setup of the chat, not the list
of all apps.

Enforced by:
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/flow/namesOfAppsInSteps.test.ts`
- `__tests__/frontend/chat/setup/otherMachines.test.tsx`
