# How requests to an AI are archived

FLUJO keeps exactly what each request to an AI contained, for the "Model turns" view, backups of Personas and support.
A request holds the whole chat so far, so writing it out each time would cost more with every answer. Instead a chat
keeps each text, tool definition and picture once, and a request is a short list of the names of its parts.

## Files

Everything of a chat lies in `db/model-turns/<conversationId>/`:

| File | Holds |
| --- | --- |
| `turns.log` | New requests, outcomes and pieces of text. Only ever added to. |
| `turns.pack` | The same, packed when enough is new. Only ever replaced as a whole. |
| `media/<sha256>` | Pictures and other media, named by their content. |
| `<dispatchId>.json.gz`, `<dispatchId>.v2.json.gz`, `<dispatchId>.outcome.json`, `canonical/` | Written by older releases. They stay readable, and are taken over one after the other. |
| `packing-<random id>/` | A pack that is being built. What is left of one after a day is removed. |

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

What a chat holds is known from the first parts alone, so the first request after a pause does not unpack the whole
archive. A frame that another one follows directly was on the disk before that one was written, so its texts are only
checked when they are read. The last frame is checked at once. Whoever writes after bytes that are no whole frame puts
an empty line in between: such a frame is then not followed directly, and is checked every time.

A piece is named by the first 24 characters of its SHA-256 in base64url. Texts are cut where their own content says so,
at about 4,000 characters, so a change moves only the cuts beside it. An id is never cut: the search for what is left of
deleted chats (`storageCare/leftovers.ts`) reads the pieces with `archivedTexts`. The names of many pieces are pieces themselves:
`{ "depth": 1, "pieces": "..." }` means that the named pieces hold names. A finished message never changes, so while it is
in memory a long chat is recognised by its messages and not written out again (`modelTurnRequest.ts`).

`"version": 3` and `"archiveVersion": 3` name this format. Reading gives the JSON that the older formats held, byte for
byte, in pieces: no size limit applies and no request is refused.

## Packing

`modelTurnPacking.ts` looks at all chats once an hour, one chat after the other, and rests as long as it works.

1. Requests of older releases are taken over one by one: each is added to the log like a new one, and its files are
   removed when its bytes come out the same. Whatever ends this, the next hour goes on with the next request. A damaged
   file stays as it is.
2. A chat whose log has grown to a quarter of its pack, and that nobody wrote to for a minute, is packed: what its
   requests reach is copied into a folder of its own, read back, and then put in place. When somebody changes the chat
   meanwhile, the packing stops, and an hour later there is another. What was damaged before is missing in the pack too,
   and all else is packed.
3. Pictures that no request names are deleted when they are older than a day.

Every write is a short step of its own, so a backup and all other chats have their turn in between. Two FLUJOs on the same
data can pack the same chat: each builds a complete pack in its own folder.

An older FLUJO reads only the files that older releases wrote. After going back to one, "Model turns" shows none of the
requests that are in the turn files, also not those that were taken over.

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
