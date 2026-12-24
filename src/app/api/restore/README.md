# Restoring a backup in one request

`POST /api/restore`, `multipart/form-data` with

- `file`: the backup ZIP file
- `selections`: a JSON array out of `models`, `mcpServers`, `flows`, `chatHistory`, `settings`, `globalEnvVars`, and for files of older versions `encryptionKey` and `mcpServersFolder`

```bash
curl -fsS -F "file=@flujo-backup.zip" -F 'selections=["flows","chatHistory"]' http://127.0.0.1:4200/api/restore
```

For a large file use `POST /api/backups` (see [backups](../backup/README.md)): the file goes there in parts, and the restore goes on after an interruption.

## Answer

```json
{
  "success": true,
  "status": "complete",
  "selectionResults": { "models": { "restored": 1, "failed": 0 } },
  "leftOut": []
}
```

| Status | HTTP | Meaning |
| --- | --- | --- |
| `complete` | 200 | everything chosen is back |
| `partial` | 200, `success: false` | what came back stays; `leftOut` names the rest and why |
| `failed` | 500 | nothing came back |
| `empty` | 400 | the file holds nothing of what was chosen |

A file that is damaged or is no backup, or comes from a newer FLUJO, answers 400 before anything is written. A full disk answers 507.

Restoring adds and replaces: an agent, model, setting or chat with the same id is replaced, everything else stays. Restoring the same file again is safe. Entries are checked against their checksums and are never written through links or outside the workspace.
