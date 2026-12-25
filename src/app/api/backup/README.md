# Backups of a workspace

A backup is a ZIP file with the models, app settings, agents, chats with their files, settings and names of global variables somebody chose. It may have any size: it is written and read piece by piece, so memory never decides what fits.

## In the background: `/api/backups`

Settings uses these routes. The work runs on the FLUJO computer, one after the other, and goes on by itself after a restart or when a full disk has room again.

| Request | What it does |
| --- | --- |
| `GET /api/backups` | `{ "backups": [...] }`, the newest first: `state` (`waiting`, `running`, `disk-full`, `finished`, `failed`), `bytesDone`, `bytesTotal`, `leftOut`, and `path` for people who may use the files of that computer |
| `POST /api/backups` `{"selections":["flows","chatHistory"]}` | starts a backup, answers 202 at once |
| `POST /api/backups` `{"selections":[...],"from":{"uploadId":"...","fileName":"..."}}` | restores a file that was sent in parts with `PUT /api/uploads/{uploadId}?offset=&size=` |
| `POST /api/backups` `{"selections":[...],"from":{"backupId":"..."}}` | restores a backup that is kept here |
| `POST /api/backups/{backupId}` | tries what did not work once more |
| `GET /api/backups/{backupId}/file` | the ZIP file; `Range` goes on with an interrupted download |
| `DELETE /api/backups/{backupId}` | stops it when it is at work, and removes it with its file |

Everything lies in `<workspace>/backups/<id>/` until somebody removes it.

## In one request: `POST /api/backup`

```json
{"selections":["models","mcpServers","flows","chatHistory","settings","globalEnvVars"]}
```

The answer is the ZIP file, written while it is sent. `X-Flujo-Backup-Status` is `complete` or `partial`. An empty or unknown selection answers 400, a full disk 507.

## What is in the file

- `backup-info.json`: version, selections, `status`, `selectionResults` (`completed`, `empty` or `failed` for each selection) and `leftOut`
- `storage/<key>.json`: models, app settings, agents, settings, global variables
- `storage/conversations/<id>.json`: one chat, one message per line
- `storage/shown-messages/<id>.json`: everything a chat shows, when that is more than its AI is given
- `storage/run-resources/<id>/`: the files and large results of a chat

Files from FLUJO 3.51 and older (version `1.0`) stay readable. A file from a newer FLUJO is refused with the advice to update.

Not in the file, on purpose: credentials, values of global variables, addresses of models, how apps are started, encryption keys and the program files of apps. Connections need their keys again after a restore. Text people wrote is kept as it is, so look at it before you share the file.

`leftOut` names everything else that is not in the file, with the reason: `unreadable`, `incomplete` (a chat that lost messages), `missing` (its file is gone), `host-access`, or `agent-memory`. Chats of agents with memory are counted and not named; they belong to the agents' own backup in Settings. A chat with such an agent in an older file comes back only to read, without the identity of its agent, and one whose agent is still there stays as it is. A chat that is being answered during a restore goes on, and the restored one is added beside it. One unreadable part never keeps the rest out.
