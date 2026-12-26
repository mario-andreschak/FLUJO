# Bring in your chats

Go on in FLUJO with chats you began in Claude Code, Codex, ChatGPT or Claude.

## Chats on this computer

Open **More for the chat list → Bring in chats**, or **Settings → Storage and backup → Bring in chats**. When there are
chats of Claude Code or Codex on the computer FLUJO runs on, the start page also offers them once in one line. Used or
closed, that line does not come back for you.

The panel lists the chats by folder, the newest first. Those of the last 30 days are ticked. Tick what you want, then
press **Bring in … chats**. You can go on working meanwhile: a line in the list of chats, on a phone also on the start
page, says how far it is, and then what came. **Stop** keeps the chats that came so far. **Undo** moves the copies to the trash.

The list needs the right to look into folders of the FLUJO computer. Somebody without it brings a file.

## A file

**From a file** takes

- the export of ChatGPT (**Settings → Data controls → Export data**) and of Claude (**Settings → Privacy → Export data**),
  as the zip that was sent to you or as the `conversations.json` in it,
- a backup of FLUJO. Only its chats come in, and a chat that is here already stays as it is. To bring back everything else,
  use **Bring back a backup**. Where several people work, only somebody who manages the workspace can do this.

FLUJO finds out by itself which one it is. The file may be several GB.

## What comes in

- What you and the AI wrote, with the true times, so an old chat stands under its own date.
- The steps of the AI with what they brought, and the chats of its helpers.
- Pictures and files you gave, when the other app kept them. Otherwise the name of the file stands in the message.
- The place where the other app summed up what was before. The AI reads on from there; you still see everything.
- The folder of the chat, when it is still there. **Details → Progress** says otherwise where the chat worked, and always
  from which app it is and when it came.

A chat goes on like every other: with an AI of the same maker when one is connected, otherwise with the one you usually
use. The hidden thinking of an AI does not come in. A step that had not ended counts as ended.

## A copy

FLUJO only reads the files of the other app and never changes them, also when you delete the copy.

Bringing the same chat again makes nothing double. If it went on in the other app, the new part is added, also when that
app was still writing an answer the first time. If you went on with it in both, it comes as a second chat.

## When something does not work

- **"This version of … writes its chats in a way FLUJO cannot read yet"**: the other app changed its files. **Report it**
  opens a report with the name and version of the app, and nothing of your chats.
- **A damaged line** is left out, and the rest of the chat comes in. The panel says how many there were.
- **The disk is almost full**: it waits and goes on by itself when there is space.
- **FLUJO was closed**: it goes on after the next start.

## For whoever looks after FLUJO

- FLUJO looks into `CLAUDE_CONFIG_DIR` (otherwise `~/.claude`) and `CODEX_HOME` (otherwise `~/.codex`) of the account it
  runs under. Before somebody opens the list it only looks whether there are files with the right names, and opens none.
- The list needs the right `host`, like looking into folders. The page only sends ids that FLUJO gave out, never a path.
- On Windows, chats inside WSL are not found.
- The work is one job per person and workspace folder `chat-imports`, one after the other. The routes are in the
  [API reference](../api-reference/routes.md) under `/api/chat-imports`.
- `npm run record:other-chats` runs the Claude Code and Codex that FLUJO brings along against a stand-in AI, in a home
  folder of their own, and writes the samples for the tests in `__tests__/otherChats/samples` anew.
