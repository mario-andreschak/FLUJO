# Workspace trash

Deleting is never refused because something is in use, and it asks no question. The thing goes to the trash of its workspace, the page says what that did and offers "Undo", and "Recently deleted" keeps it for 30 days. The one trash service is `src/backend/services/trash`. Only chats have their own, see [Conversation list, live updates and trash](./conversation-list-index.md).

## What is stored

One record per deleted thing, in the storage collection `trash`: its kind, id, name, the time it was deleted, the time it goes for good, and the saved thing itself exactly as it was stored. Keys and secrets stay encrypted as before. The routes hand out everything except the saved thing.

| Kind | Saved thing | Kept beside it until the record goes |
| --- | --- | --- |
| `automation` | the automation | waiting starts, run history, trigger state |
| `automation-starts` | the starts that waited in line and were cleared, and the automation as it was then | one skipped run for each in the run history, gone again after a restore |
| `ticket` | the tickets deleted together | |
| `flow` | the agent | its older versions |
| `mcp-server` | the app's settings | the unpacked files of an MCP bundle |
| `model` | the AI model and its place in the list | |
| `package` | the install record; the agents, apps, AI models and automations of the package are records of their own that name it as `parentId` | |
| `harness-run` | the test of an agent with every answer; one that was at work goes on after a restore | |
| `persona` | the Persona | its memory, tasks, history, own agents and home folder |
| `persona-task` | the tasks or goals deleted together | |
| `persona-draft` | the unfinished Persona | |
| `persona-role` | the Role | the Role itself, hidden (`deletedAt`), so Personas made from it keep their version; it goes with the record only when nobody uses it |

An entry comes back member by member and the entry itself last. When a member fails, the rest still comes back and the entry stays listed, so restoring it again finishes the job. A member whose entry does not exist, because a delete stopped half-way, is listed on its own.

What is kept beside a record belongs to the thing, not to one record. It goes only when no other record of the same agent or app needs it. The files of an MCP bundle also wait for work that began before the delete; installing the bundle again meanwhile uses the next free folder (`hello-2`).

Records past their time are cleared when FLUJO starts and whenever "Recently deleted" is opened. Changing the workspace password or key also changes the keys inside deleted AI models and apps (`credentialMigration.ts`), and a snapshot for a worker leaves the trash out.

A new kind needs a delete that calls `putInTrash`, a line in `entityRestore.ts`, and one in `expiration.ts` when something is kept beside it.

## What uses the deleted thing

A delete changes nothing else. Places keep naming the thing they used, so restoring it is all that "Undo" has to do, and a choice somebody made in the meantime is never overwritten.

- **Chats at work** finish with what they started with. Their agent is a copy in the chat. A helper or an AI model deleted after the run began is read from the trash. A deleted app stays connected until the last chat that uses it has ended (`retireServer` in `mcpLeasePool.ts`), and a sign-in it renews until then is kept in the trash too. When FLUJO starts again meanwhile, the work that goes on brings the app back the same way (`bringBackDeletedApps` in `deletedApps.ts`).
- **An agent whose AI model was deleted** goes on with the first other AI model it may use (`standInModel`), never with one outside its allowed list. When there is none, it says that it needs one.
- **A stand-in list** (fallback policy) goes on with the AI models it still has.
- **A step whose app was deleted** runs without the app. The chat names the app once, to the person and to the AI (`appsOfRun.ts`).
- **An automation whose agent or app was deleted** stays switched on and says on its card that it needs another one. So does an agent whose helper was deleted. Both stand under "Needs you" in the chat list too, one entry for each deleted thing, where one choice solves all of them (`src/backend/services/pendingInputs/missingThings.ts`).

The answer to a delete says this in numbers: `DeletedSummary` in `src/shared/types/trash.ts`. Routes that answer without a body carry it in the header `X-FLUJO-Deleted`.

When the id or name was given to something new in the meantime, the restored thing gets another one.

## What says that something is gone

One function decides what is missing and what brings it back: `goneIfNotHere` in `src/backend/services/missing/goneThings.ts`. It answers with the newest name, the trash record and the day it goes for good (`GoneThing` in `src/shared/types/gone.ts`). The setup of a chat, the list of automations and the list of agents carry its answer, and every page can ask with `GET /api/missing` (`useGone`).

One line shows it: `src/frontend/components/trash/Gone.tsx`. It names the thing and offers "Bring it back" and, where another one can do the job, "Choose another". When FLUJO goes on with something else, the line says with what. It goes by itself once the thing is here again, in every window, because the answer is read again when a thing of that kind changes. An address that leads to a deleted thing shows the same words in place of the thing (`GoneHere`), never something else.

## Machines

A disconnected machine belongs to the installation and not to a workspace, so its record stays with the links (`linkStore.ts`, `ended`). For 30 days `POST /api/fleet/links/deleted/{machineId}` connects it again without an invitation: both sides still know each other's key. When the other side has cut the connection itself, it refuses, and then only an invitation helps. The page shows these machines in the same "Recently deleted".

## Workspaces

A deleted workspace keeps its folder. An empty file `.deleted` in it says so, and its time is when that was (`src/utils/workspace.ts`), so nothing that has a file open can stand in the way and a crash leaves nothing half done. From that moment no list has it and no request can choose it. `workspaceDeletion.ts` then lays it to rest in the background: new runs wait, the automations stop, the chats at work go into its trash as they stand, and its apps close. When it comes back, all of that is undone, and the chats go on from their last words.

After 30 days, or with "Delete for good", the folder goes, once a start of the workspace that is still under way has ended. Whatever a program still holds goes with the next look, once an hour, and such a workspace cannot be brought back any more. The name of the folder is not used again before FLUJO has started anew. A backup of agents or a transfer of keys that is brought in under the name of a deleted workspace makes a new one, which people see under that name.

FLUJO up to 3.51 does not know the mark. After going back to it, a deleted workspace is in the menu again, and its automations run. The next FLUJO that knows the mark then takes it as a workspace like any other. It sees it by the file `db/mcp_shipped_bash_repair_migration_v8.json`: deleting removes it, and only an earlier FLUJO writes it again while the mark is there. For anything else that was written in a deleted workspace, the 30 days count from the last change.

A window that is still open in it is covered by `AccessEnded.tsx`: what happened, until when it can come back, "Bring it back", the way to another workspace, and the text typed so far. What the person was saving waits and is saved once the workspace is back. A link into it, or a new start, shows the same (`WaitingRoom.tsx`).

## Deleting with a plan

`DELETE /api/flow/{id}`, `DELETE /api/mcp/servers/{name}` and `POST /api/packages/uninstall` still take a `plan` that says what each place uses instead. Those choices are carried out first; then the thing goes to the trash like any other.
