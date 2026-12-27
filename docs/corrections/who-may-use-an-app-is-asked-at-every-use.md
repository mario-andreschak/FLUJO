# Who may use an app is asked at every use

Whether somebody may start programs was once asked only when a program started. An app stays up and works for
everybody in a team, so that was too late: the question belongs to every use, and it is about the person the work is
for. An automation asks for the person who set it up, a running chat for the person who sent the message.

`leaseForPerson` is the only way to a running app. Without the right, an app that reaches the whole computer answers
one sentence that an agent can go on with, and the file app keeps to the files of the workspace and of the chat's
project. An admin opens such an app for everybody on purpose (`openAppForEverybody`) and can take that back at once.

A file app that keeps to such files says so (`io.flujo/own-files`), and it judges the address it really opens, never the
one that was typed: a shared value, a link or another spelling can stand for something else. It changes nothing that Git
keeps for itself, because a setting there names programs that Git, and so FLUJO, starts. A new tool that changes files
finds its path with `resolvePathToChange`.

What FLUJO itself shows of files a chat changed, and what it brings back, asks the same question (`onlyFoldersFor`).

A new method that takes an app, or a new trigger, is written down in the two tests below: it asks, or it says why it
needs no question. A new app of FLUJO's own says what it `reaches`.

Enforced by:
- `leaseForPerson` in `src/backend/services/mcp/appUse.ts`
- `mayLookAt` in `src/backend/services/projects/ownFolders.ts`
- `onlyFoldersFor` in `src/backend/services/mcp/appUse.ts`
- `assertNotKeptByGit` in `mcp-servers/filesystem/src/pathConfinement.ts`
- `__tests__/accounts/appUse.test.ts`
- `__tests__/earlierFiles/filesForPeople.test.ts`
- `__tests__/accounts/appUseQuestion.test.ts`
- `__tests__/accounts/hostAccessStartPoints.test.ts`
