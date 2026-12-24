# How requests to an AI are archived

FLUJO keeps exactly what each request to an AI contained, for the "Model turns" view, backups of Personas and support.
A request holds the whole chat so far, so writing it out each time would cost more with every answer. Instead a chat
keeps each text, tool definition and picture once, and a request is a short list of the names of its parts.

## Files

Everything of a chat lies in `db/model-turns/<conversationId>/`:

| File | Holds |
| --- | --- |
| `turns.log` | New requests, outcomes and pieces of text. Only ever added to. |
| `turns.pack` | The same, packed once nobody has written to the chat for a day. Only ever replaced as a whole. |
| `media/<sha256>` | Pictures and other media, named by their content. |
| `<dispatchId>.json.gz`, `<dispatchId>.v2.json.gz`, `<dispatchId>.outcome.json`, `canonical/` | Written by older releases. They stay readable until packing takes them over. |

Nothing is shared between chats. Deleting a chat deletes its folder, so nobody has to count who else needs a piece, and
a crash cannot leave a wrong count.

## Frames

Both turn files are rows of frames (`modelTurnFrames.ts`):

```
\n{"turns":3,"about":<bytes>,"texts":<bytes>}\n
<zstd: {"turns":[...],"outcomes":[...],"pieces":"<names>","lengths":[...]}>
<zstd: the new pieces, one after the other>
```

Both parts carry a checksum. A frame that does not read as a whole, like the rest of a write that a power cut ended, is
passed over and the next one is found by its first line. A request is on the disk before it is sent.

A piece is named by the first 24 characters of its SHA-256 in base64url. Texts are cut where their own content says so,
at about 4,000 characters, so a change moves only the cuts beside it. An id is never cut: the search for what is left of
deleted chats (`storageCare/leftovers.ts`) reads the pieces with `archivedTexts`. The names of many pieces are pieces themselves:
`{ "depth": 1, "pieces": "..." }` means that the named pieces hold names. A finished message never changes, so while it is
in memory a long chat is recognised by its messages and not written out again (`modelTurnRequest.ts`).

`"version": 3` and `"archiveVersion": 3` name this format. Reading gives the JSON that the older formats held, byte for
byte, in pieces: no size limit applies and no request is refused.

## Packing

`modelTurnPacking.ts` looks at all chats ten minutes after the start and then once a day, one chat after the other. It
copies what the requests reach into a new pack, checks every piece against its name, takes over files of older releases
once their bytes come out the same, and only then puts the pack in place. If the chat changed meanwhile, it stays as it
is until another day. Pictures that no request names are deleted when they are older than a day.

Scripts read complete files with `TurnFiles`:

```js
import { TurnFiles } from '../src/backend/execution/flow/modelTurnFrames.ts';
const archive = new TurnFiles([await readFile('turns.pack'), await readFile('turns.log')]);
archive.snapshot(archive.turns.keys().next().value);
```

## Tool schemas

The Claude adapter turns the JSON schema of a tool into the form its SDK takes and archives the JSON that belongs to it.
A schema that cannot be followed to its end (references can make a small one endless) stays in the description of the
tool, and its fields are taken as they come. It no longer stops the request.

## What it costs

`modelTurnArchive.test.ts` lets a chat grow to 100,000 messages in 1,000 requests and fails when the files grow faster
than the messages. `modelTurnArchiveAdapters.test.ts` compares the archived request of every adapter with what the former
format held.
