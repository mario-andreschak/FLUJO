# Chat page state contract

The chat page is in `src/frontend/chat`. It opens at `/` (Start, or a new chat)
and at `/chat?conversation=…` (one chat), and its list stands in the left column
of every page (`ChatFrame.tsx`). `src/frontend/utils/chatAddresses.ts` makes and
reads its addresses. This page says how the parts of the chat page and the server
agree on what is shown. How the server keeps its side is in
[Sending a message](./chat-sending.md).

## Owners

- `src/shared/types/chatPage.ts`: requests, answers and stream words, and the
  one order of the chat list (`compareChats`, `isInChatList`), used by the
  server to cut pages and by the page to place a changed chat. `chatGroupOf`
  alone says which chats need the person: the group, its number, the window
  title, the menu button of a phone, Start and the filter all ask it. A failure
  needs the person until its news were seen (`isNewFailure`); a question until
  it is answered.
- `src/frontend/chat/api`: typed requests and the one stream of a window.
- `src/frontend/chat/store`: what the page knows. Plain TypeScript, no React.
  `store/react.tsx` connects it with React parts.

| File in `store/` | Owns |
| --- | --- |
| `numberedCopy.ts` | How the server's word gets into a copy. The only place that compares numbers. |
| `list.ts`, `matters.ts`, `chats.ts` | The three kinds of copies: the list, what needs the person, one chat |
| `chatWords.ts`, `messagePages.ts` | What a word does to a chat; pages of messages and their gaps |
| `changes.ts`, `actions.ts` | The person's own changes and what can be done with chats |
| `talkActions.ts` | Going back, branches, a changed message, messages left out for the AI |
| `work.ts` | Workflows, teams and other AIs that work beside a talk, read once for all that show them |
| `sending.ts`, `drafts.ts`, `deviceStorage.ts` | Messages on their way, message boxes, and how both survive a reload |
| `uploads.ts`, `mentions.ts` | Files on their way; the names in a text and the words they stand for |
| `connection.ts`, `asking.ts`, `lanes.ts` | The stream; asking again after trouble; one after the other |
| `core.ts`, `state.ts` | Putting copies and own changes together, and the state that parts read |

A part of the page reads with `useChatStore(state => …)` and acts with
`useChatActions()`. State is read-only: it changes by the named actions and by
the server's word.

## The server's word

The list, the open matters and every chat are numbered: each change on the
server gives the next number. An answer that contains a copy says at which
number it was read, and a stream word says from which number to which it goes.
A copy ignores what it has, applies what follows, and is read again when
something is missing in between. Words that arrive meanwhile are kept and
applied behind the answer. There is no other way a copy changes.

The first word of a stream, `hello`, says from which numbers the stream goes on.
These are the numbers the page asked for, or the present ones when the page had
none or the server cannot say the missed words again. Every `ping` says up to
which numbers everything was said. A copy that is behind them is read again, so
a word that got lost anywhere is made good with the next ping. `hello` and every
`ping` also say the server's time (`now`): the page counts how long something
takes with it, because the clock of a phone can be wrong.

`hello` also names the server's life. Numbers that the server had given but not
saved before a restart can be given again for something else, so with another
life every copy is read again and the answer counts, also with a lower number.
`chat-reset` does the same for one chat that became another one, for example
because the person went back to an earlier message. So does `message:removed`
with `fromChat`. Without it the message only left what the AI is sent, and it
stays in the talk.

A window has one stream for the list, the matters and the opened chat, on every
page. A browser allows only a few open connections to one server, so windows that
nobody looks at let go of theirs. One of them for each workspace keeps it (it
holds a lock of the browser, `flujo-keeps-watch-over-chats`) and tells the news.
When it closes, the browser hands the lock to the next one. Without HTTPS the windows
agree on it among themselves (`utils/windowLock.ts`).

Chats that were opened before stay in memory, are shown at once when the person
comes back, and catch up from their number. Together they may fill a part of the
memory the browser gives the page (`roomForChats`), so a strong machine keeps
hundreds of them and a small one a few long ones. When they fill more, the ones
opened longest ago go first and are read again when somebody opens them. The opened
chat and the chats shown beside it always stay.

Every error of the stream, and silence for two pings, ends it. It is opened
again with growing pauses, at once when the network or the person is back.

## The person's own changes

A change is never written into a copy. It is an entry in an ordered list that is
applied on top of the copies when the page is shown. It leaves the list

- when the copies have reached the numbers in the server's answer, or
- when the server says no. Then the copy shows through again, whatever it says
  by then, with a sentence for this action.

Without an answer (lost, or the server says "not now": 401, 408, 423, 425, 429,
502, 503, 504) the same request is made again with growing pauses. Therefore the
server must give the same answer again to a request it has already carried out.

Changes of one kind on one chat go out one after the other. As long as the first
message of a new chat is on its way, a name, marks and deleting wait behind it.
Going back and its "Undo" share the lane of the messages. Whatever looks at the
talk to do something with it (the preview of going back, going on in another
chat, a corrected message) waits for that lane first: an "Undo" on its way
brings back the messages it needs.

Stop never waits. It names the work the person saw (`StopChat`), because it may
be asked again much later: the server ends that work or does nothing, and never
ends work that began meanwhile.

Messages work the same way with two additions. They are kept on this device from
before the first request until the server has them, so a reload does not lose
them, also when the chat itself is new. And a refused message is not taken back:
it stays in the talk as failed, and the person tries again, edits it, or takes
it out. Its text never replaces what stands in the box.

Deleting a chat holds back the messages that are on their way to it, also when
the server has never heard of the chat. Restoring brings them back as not sent:
nothing goes out by itself. When one of them had arrived after all, the server's
copy of it counts.

A message stands either in the pages or in `outbox`, never in both.
`standsInTalk` decides once where an own message is shown: at the end of the talk,
or above the box when it was sent into a run that goes on. The server first answers
`waiting` to every message, so its answer never moves a message to another place.

A message that is not with the agent yet can be edited or taken back. When it is
edited, its text and files are in the box at once, also without a connection. When
the server says that the agent already has it, they leave the box again, the
message stays, and a sentence above the box says so.

A chat exists when one of its messages is with the server. When the last message
that could make it is edited or taken back, there is no chat: what stands in its
box, a command that was being tried there, and its setup go to the box of the new
chat, and the page shows that one (`onMove` of `editMessage` and
`removeMessage`). When it turns out that the server has the chat after all, because
only its answer was lost or slow, the page goes back to it with everything that
stands in the box.

## Messages

A chat holds pages of messages in the server's order. A page names the message
from which older (`before`) or newer (`after`) ones are missing; without a name
the next page follows directly. New messages go behind the last page only when
the end is loaded. After a gap the page around the reading place is loaded.

A turn is a message of the person with all the work and answers for it, and it
can hold thousands of messages. A page may begin or end in the middle of one.
Then it also says how the turn began (`begin`: its first message, how many steps
were done before this page, and which files they changed) and which message is
its last (`end`). With that the question, the answer and one line for all of the
work are shown without loading the work itself. A server gets both from
`turnsCutBy` in `src/shared/utils/talkTurns.ts`; the store counts in the same way
when it lets go of messages in the middle of a turn.

The part that shows the messages names the ones to let go, by their ids
(`letGo`). What arrived after it looked is not among them, so it stays.

## What the person has seen

When a chat has news in the list, the server says which message the person saw
last (`seen`): the newest one up to the time of their mark (`seenAt`), or a later
message of their own. In a branch or a version all that was copied counts as seen. The store
remembers what was seen here since then (`setLastSeen`). A chat opens at the
place where it was left, else at the first message after the last seen one, also
when that is more than a page back. Whoever writes something before the chat is
there comes to its end instead, where their message stands. While a chat that was opened before is being
brought up to date it is `catchingUp`; this ends with the first `ping` that
covers the numbers from `hello`.

## What waits for the person

A question, a form, an approval, a step of an agent or a decision is one matter
with one id, whatever shows it: the list, a card in the talk, a notification.
`MatterOptions` says what each kind shows, `actions` what can be answered. A
card offers only the actions the server names, so a new one such as `always`
appears with the server that knows it. With `takesReason` the server hands a
`reason` to the AI with the no; without it the card asks for none. An approval
names the app of its tool: in the name (`app__tool`), or in `app` when the name
does not say it. Without that a person would take work elsewhere for work on
this computer.

The first answer counts. The server closes the matter with the next word, and
every place that showed it is empty. An answer that comes too late gets the one
that counted, and the page says that it was answered elsewhere. The server may
leave out of that answer what was written, such as the content of a form: only
what it names is compared. When the server says no, the card stays with
everything the person typed. As long as no card is there to say it, the talks in
`ChatProblem.chats` say what happened to an answer: not saved yet, or nobody
waits for it any more.

A matter that was asked in the chat of a helper names it in `helper` and shows
in the chat of the person too.

What was answered is read from the messages. A line that says what is different
from here on is a message with the role `system` and `setupChange`. It never goes
to a model.

## Places in a talk

`GET …/search?q=` answers with places in the whole chat, newest first, and
without words with the messages of the person. The server and the page take the
words apart the same way (`searchWords`), so what was found is also marked.
`indexed` below 1 means that the server still reads older messages: the page asks
again a while after each answer until it is done. While the server does not
answer, the page keeps the places it knows for these words. Without any it looks
through the messages it has. It says both.

Going back takes out a message and everything behind it. The person's own
message returns into the box with its files, in front of what stands there. Undo
puts the messages back and takes those words and files out of the box again. When
the person changed the words since, both stay. Files that another program holds
open are named in the answer (`filesLeft`), and "Try again" puts back only these. Undo is offered (`wentBack`) until
the server has done it or the person puts it away. Once the chat went on it
cannot be undone any more: the server says 410 and the page says so. A chat at
work is stopped first.

Going back and a branch carry an id made by the page (`operationId`, and `id` of
the new chat). Asked again with the same id, the server does nothing and gives
the same answer. The page asks again while the first request may still be at
work, so going back and its Undo wait for each other in the lock of the chat.

Whoever cancels going back while it is on its way has it undone with the same
id, because the server may have done it. 404 means that it never happened. What
the person sends meanwhile goes out after that.

A changed message never overwrites the old one: it is sent in another version of
the chat, a copy that ends before it (`corrects` of the fork route). To the
person all versions are one chat. The list shows the version that asks, works or
was written in last; the rows of the others name it in `shownAs`. All of them
carry the same name and marks, and are searched, deleted and brought back
together. `versions` of a row names all of them and says which message stands in
place of which one, and `versionsOfMessage` makes the arrows "2 of 3" from it. What
the corrected message had begun is ended. "Answer again" is the same with the message
as it was (`again` of the fork route); the arrows then stand under the answer. Whoever cancels gets no version: one that
was made anyway is deleted. A version without its corrected message, because the
person went back before it or the page was closed too early, never takes the place of
one with words.

A run of an automation, a helper and a part of a meeting have their own place in the
list, so they have no versions: a message corrected there begins a chat of its own.

A branch the person asks for is a chat of its own. `branchOf` says where it began,
also when that chat is gone. It is called "Shop 2" until its AI names it after the
first answer in it.

## Work beside a talk

Workflows, teams and other AIs that were asked stand in `work`, by chat. They are
read when somebody shows them, when the stream says that they moved, and every
few seconds only while something works and the page is seen. There is one request
at a time, and none after a real no.

## The last visit

`visits.ts` notes in this browser when the person was last here (`useIsPersonHere`), once a minute and when they go. Who
comes back after half an hour or more was away from that note until now. Start asks the server how many chats ended or
began to wait in this time (`newsFrom` and `newsTo` of the list, `countNews`), and the same two times are the filter of
the list the line leads to, so the number and the list always agree.

## The list

The list stands under headings (`src/shared/chat/chatSections.ts`): "Needs you",
"Working", "Starred" and "Automations" first, then the days, folders, agents,
sources or automations the person groups by. The server and the page make them
with the same functions, and the page says which day it is and in which time zone.
Every answer names all headings with their numbers and the rows of the first open
ones, so nobody loads chats to count them, and a closed heading costs no row.
"Needs you", "Working" and "Automations" always come whole.

The list is read in pages, each of them in one section. Only the first one is read
when the page opens, the next ones as the person scrolls near the end of an open
section, and as many again as were shown after a gap. A section that is read to
its end is counted by the page; the numbers of the others are asked for again
(`limit=0`) a moment after a change that may have touched them. The whole list and the search or filter that is shown are then read
together and replaced in one step, so nothing is empty in between. "All
chats" (choose all, delete all) asks for their ids (`everyChat`).
A search asks the server when the typing pauses; until then it shows what is
known.

The first page of the last visit is kept on the device and stands there in the
first picture, before the server answers. The server's answer replaces it whole.
It is not kept where several people sign in, because the next visit may be of
somebody else, and it is forgotten as soon as the server refuses the list.

A working chat's row says its last step. The server sends the step as a sentence
of the catalogs with its values (`ChatActivity`), so every window says it in its
own language. While its AI does not answer, the row has `retryAt` and says that
instead.

Work that the person holds before a step (`waitsFor: 'test'`) is known after a
restart too: nobody works then, so `heldRunOf` reads it from the saved chat. A
message to it lets the held step run first (`letHeldWorkGoOn`) and then comes to
the agent like any other message.

What the person filters by is kept on the device (`listView.ts`). A number of days
is kept as such and becomes a date when the list is asked for, so "7 days" means
the last seven tomorrow too. What a link leads to and the deleted chats are not
kept. The opened chat has its row in every filter but that of the deleted chats
(`beside` in `useShownChats.ts`); "choose all" leaves it out.

The parts in `src/frontend/chat/list` place the rows by known heights without
asking the browser and draw only those near the view. While the pointer rests over
the list every chat and every opened helper keeps its place (`heldEntries`,
`heldHelpers`); what changed shows inside the rows. The order follows when the
pointer leaves, when the person writes somewhere or goes to another window, and
when an action was done with a chat.

A row can stand for several chats: `troubleOf` names what fails again and again,
and `entriesOf` makes one row of all with the same name in the same group.
`groupedEntries` then puts them under their headings, leaves out what is too much
for the groups on top, and shows nothing of a closed group but the opened chat. Only what
is shown is folded: counts, "choose all" and "Put away everything that failed" go
by the whole list. "Put away" in the list and on Start sets the mark `seenAt` of
each chat, for this person, so "Undo" takes the mark back and nothing about the
chat itself has changed. "Put away" on the card inside a chat ends the question
for everybody. "Try again" lets the chats begin again; its "Undo" is the answer
`take-back`: the work stops and the chat ends again for the reason it had before
(`endBefore` in its state). `canTryAgain` says for which chats there is a "Try
again": not for a meeting, which goes on in its own way.

A chat that is opened comes into view once. What happens to its row afterwards
moves nothing, so a person can open one failure after the other.

A chat of a linked machine has no row on this machine's server. What was seen of
it here is kept in the same marks under its id (`PATCH
/v1/chat/conversations/marks` takes it), and stands in its matter as `seenAt`
(`matterNews.ts`); the page makes its row from that.

The rows of helpers are not in the list. They come when a person opens the helpers
of a chat (`helpersOf`) and stand among the other rows of the state, so that a
row, its menu and "Stop" know a helper the same way as a chat.

A chat that is being stopped or duplicated says so in its row (`state.doing`,
taken from the own changes on top of the server's copy). What can be done with
chats is decided in one place, `actionsFor`: the menu, the bar for several chats
and the keys ask it.

## What a part reads by itself

The to-do list of the agent comes with the chat, and the stream keeps it up to
date. Goal, AI teams, workflows, files, helpers, what was used and the debugger
do not stand in the copy: only the panel at the right shows them, and only while
the person looks at them. For each of these topics `chat.changes` counts how
often the stream said that something is another one. A part reads its answer with
`ask` when it is opened and again when its count is another one, so nothing asks
the server at rest. The server says a changed goal and a changed team with the
live events `goal:update` and `team:update` (`executionEventBus.announce`). They
are sent where the goal and the team are saved, carry no content, are not kept
in the log and go nowhere when nobody has the chat open. Helpers in the
background say nothing on the stream of the chat; its row counts them, so what
shows helpers uses `useChangesOfHelpers`.

What grows with the chat is not read again for each change. The requests to an
AI and the steps of the work are read once and then changed by the words of the
stream (`listen`), and read again only after a gap. The steps have pages of
their own (`useWork`), because the talk lets go of pages nobody looks at.

`ask` goes on after trouble like every other request. It ends when the part is
closed or with a no of the server. An error inside the server (500 and above) is
no such no: only the server's own words "this is not here" show as nothing.

The page follows one chat. For the chat of a helper that is shown beside it
(`showBeside`) or read by a part (`listen`), the stream brings the changed rows
of the whole family of the opened chat: its starter, its helpers and theirs. A
changed row means that the chat is read again, once more when it changes while
it is being read. A chat somebody shows or listens to is never let go of.

The panel in `src/frontend/chat/details` keeps on this device whether it is
open, its part and its width, and in this window, for each chat, what was opened
in it, its app views and a goal somebody has begun to write. The page gives it
the talk of another chat, the steps of the work and the way back to an earlier
message (`ChatWithDetails`), because the parts of the page do not know each
other. Other parts lead into it with `useDetails().open({ part, section })`, and
to the view of an app with `openApp`. A helper action that needs another chat and
a part of Details changes both in one address, so the requested part also opens
on a phone. An app has one view, which gets each newer result. The way to the
opened chat itself closes the panel: two talks of one chat would share its pages,
and each would let go of what the other one shows.

## Drafts

Every change of a box is written to IndexedDB at once, one write at a time, and
compared by time inside the transaction, so of two windows the newest wins. Sending
takes only the words it knows out of the box: it names the time of the draft it
sent, and a newer one stays, on the device and in every window. The bytes of a file
are stored once and stay until no draft and no message on its
way has the file. Drafts, unsent messages, reading places and what somebody
opened in a talk belong to one workspace and, with sign-in for several people, to one person. A slow device
does not hold up the page: after a second the chat opens at its end.

A page that goes away cannot finish such a write, and one that just opened may not
have read the device yet. `flush()` therefore leaves what is not written in
`localStorage` (`utils/leftBehind.ts`), which happens at once. The next page takes it:
the newest draft wins, and words typed before the old draft was read stand behind it.
When it was not known yet who used the page, only a sign-in on this browser takes
the words away, so nobody else gets them.

Beside text, names and files a draft keeps the skills chosen for the next message,
with their names, and, for a new chat, what the person chose of who answers, folder
and level. Only what was chosen is kept; what a new chat begins with comes from the
server. When a message edit cannot be taken back, only the skills that edit restored
are removed again; skills already chosen for the next message stay.

"Try it" beside the steps of an agent has a box of its own for the new chat, one per
agent, and changes nothing a next new chat begins with: `triedAgent` names the agent,
`deviceOfThisPage` chooses the box. Everything else is shared, so a message sent there
arrives even when the panel is closed at once.

The text of a command leaves the box while `tryCommand` tries it. The draft keeps it
meanwhile, so it stands in the box again when the command did nothing or the page
was closed.

A name such as `@Invoice checker` is short in the box and exact in the message:
the draft keeps what each name stands for, and the message gets a link instead,
`[@Invoice checker](/flows?flow=…)`. The talk shows the link, and a message that
is edited comes back with the name.

## Files

A file goes to the server as soon as it is in a box, three at a time so that the
stream and the person's actions keep their connections. It has the same id here
and there, so an upload that is made twice gives one file. It goes in parts
(`PUT /api/uploads/[id]`), so after a cut or a reload it goes on where it was;
`PUT /api/chat/attachments/[id]?name=&type=` then gives it its name and answers
what the AI gets of it. `uploads` in the state says how far each one is.

Sending never waits for an upload in front of the person: the message leaves the
box, stands in the talk as sending, and goes out when its files are on the
server. An upload without an answer goes on by itself, also after a reload. One
that the server refuses keeps the message on this device as failed, with "Try
again" and "Edit". "Try again" also brings a file the server has thrown away
because nobody used it for a long time. When a file changed on the disk before it
was uploaded, the copy on this device goes to the server; without a copy the
person is asked to add it again.

What is typed into a card or a changed message is a draft like any other, in a
box of its own (`boxIn`, `typed`). It leaves with the matter or when the message
is sent. A password stays in the card and is never written to the device.

## Setup

`src/frontend/chat/setup` holds everything a chat is set to and every way to
connect an AI. Its parts never save by themselves: they get a `SetupInHand`,
which is the setup, `change` and what the person must know. `useSetupOfChat`
makes one from a chat of the store, `useSetupOfNewChat` one from the draft of
the new chat. That is the only difference between the two.

A change of a chat goes to the server whole and at once (`changeSetup`), waits
in the same lane as the messages of this chat, and counts from the next message.
A setup without `answerer.version` is answered by the newest version of the
agent, so "Use it" takes the version away.

Git can take long to make a folder (another branch, a separate copy). That belongs to
the chat and not to the part where it was chosen (`store/folderWork.ts`): it goes on
when the choice is closed or another chat is opened, and a message sent meanwhile stays
in the box and goes out in the new folder, as the person sent it. Another folder chosen
meanwhile counts instead. When Git could not, nothing is sent and the box says why.

A new chat starts with what `GET /v1/chat/new-chat` answers (`setupOfNewChat` in
`backend/execution/flow/chatSetup/newChat.ts`): who answers, the folder and the level
this person chose last in a chat they began here. Chats of others, chats that were
brought in, automations and agents never count, and "Don't ask" is only there for
somebody who chose it. What the person chooses on Start is sent along and comes back
checked: the name is refreshed, and an answerer that is gone is replaced. A folder is
gone only when Git could be read and does not name it, and is the project itself, never
the separate copy an earlier chat worked in. Until the answer is there the box says it
looks; nothing is guessed and corrected later.

`setup.atLeast` says how often this computer asks at least. `levelThatCounts` is what
the button shows. When the rule changes, the windows that show a chat hear of it
(`tellShownSetups`), and a new chat reads again (the topic `permissions`).

What the setup reads (`useReading`) is asked for until there is an answer, with the
pauses of the store. "Could not be read" and "there is none" are never the same:
"Who should answer?" opens only when it is known that no AI is connected. A
message sent before that waits and goes out with its words as they were. When the
server says that this person may not see something, it is not asked for again.

While nobody can answer, the AIs are read again when one was connected in this
window, however late, and when the person comes back to the window. The AI found
then answers, but nothing is sent for it. A connection can bring several AIs that
are saved one after the other; `ais` waits until it is whole.

What takes long or can fail runs in `useDoing`. Its result changes the chat only
while the part that asked is still open and the `Situation` around it is the same:
the page of the sheet, who answers, and the folder. An AI that was connected, or a
branch that was made, stays; it just does not undo what was chosen since.

`StartPage` does not know the message box, only what it hands over
(`BoxOfNewChat`): the setup, what to call when a chat was started, when nobody
can answer, and when the person wants to see the setup. The box gives back how
to focus it and how to send. So "Use and send" is the box sending, with the
words that stand in it then. The box keeps its place: what comes and goes on this
page stands below it.

`SetupServices` is all the setup asks the installation for. Tests put a made-up
one in its place.

## Why zustand

The first version had its own store and hook and declined zustand because it
would not replace the merging and paging. That is true, but it replaces the part
that was wrong: the own hook kept showing the old value when a part was given
another chat or message. zustand is small, was already installed through the
flow editor, and its hook is tested with every React version.

## Checks

`__tests__/frontend/chat/standInServer.ts` keeps the agreement and is not kinder
than a real server: it cuts pages, lets messages wait, loses unsaved numbers in a
restart, and its network holds, repeats, reorders and loses what travels. It
and FLUJO pass the same tests (`__tests__/chat/chatPageAgreement.test.ts`). Later
parts of the page use it too. The property test plays random orders of server
events, own actions in two windows and network trouble, and compares everything
the page shows with the server. Costs are counted from outside: painted parts,
compared chats, looked-up messages.

`flujo/chat-folder-imports` keeps the feature folders independent of each other.
