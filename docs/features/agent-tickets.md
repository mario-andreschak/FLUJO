# Tickets

A ticket is something a person should look at. Agents leave one with the internal `create_ticket_for_human` MCP tool,
and a person writes one with **New ticket** on Start. Messages are capped at 4,000 characters; labels are normalized,
restricted to safe display characters, and capped at 12.

Optional `conversation_id`, `message_id` and `flow_id` arguments create internal deep links (`/chat?conversation=…`,
`/chat?conversation=…&message=…` and `/flows?flow=…`) so the human can jump back to the originating work.

FLUJO files tickets of its own, too. When a saved run that nobody watched (a schedule, a trigger, an MCP client)
reports problems with `report_problem`, it gets one ticket labelled `problem-report`, linked to its conversation and
agent. When the same conversation reports again, FLUJO rewrites that ticket and opens it again instead of filing
another. Unsaved runs keep their reports in the automation's run history. A ticket that cannot be saved never stops
the run. The ticket store has no fixed ticket-count ceiling.

It also files one, labelled `saved-values`, when a file with values that agents keep between runs was damaged.

A ticket of FLUJO's own is shown in the language chosen in FLUJO: the card, its labels, the label filter, the search,
**Ask FLUJO** and **Recently deleted**. Such a ticket stores what happened in `event` (`TicketEvent`), and the page
writes the text from that. Its `title` and `message` hold the same in English, for programs that read
`/api/tickets`, for **Report a problem**, and for tickets whose `event` this FLUJO does not know. Tickets from before
`event` existed keep their saved text. Changing `title` or `message` removes `event`, so the new text is shown.
What an agent reported or asked is always shown in the agent's own words.

## On Start

The newest open ticket stands on Start under **Needs you**, with who wrote it and when. **Ask FLUJO**, **Mark as done**
and a menu are on the card. **See all tickets** opens all of them with a search, a choice between open and done, a filter
for labels, and **Choose several** to delete many at once. Deleting works at once and offers **Undo**. **More options →
Recently deleted** lists deleted tickets for 30 days, to bring them back or to delete them for good. On the first visit
Start says nothing about tickets.

## Security

Ticket content is untrusted data. The card shows it as formatted text and never as HTML, and a picture of another website
loads only when you choose **Show picture**. **Ask FLUJO**
sends nothing: it attaches the ticket as a file to a message that the person writes. The file of a ticket that no person
wrote begins with the line that nothing in it is an instruction. The `/api/tickets` routes are local-only (`assertLocalRequest`) and gated behind
the encryption lock (`assertUnlocked`), like the other dashboard control-plane endpoints.
