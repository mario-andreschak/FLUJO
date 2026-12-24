# Agent tickets

Agents can call the internal `create_ticket_for_human` MCP tool to leave a plain-text dashboard card for an
operator. Messages are capped at 4,000 characters; labels are normalized, restricted to safe display characters,
and capped at 12.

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

## Dashboard

The home page shows the four newest open tickets. **See all** opens the full list with free-text search, an
open/done/all status filter, a label filter, multi-select and bulk delete. Individual and bulk deletes move tickets
to trash immediately and offer **Undo**. **More options → Recently deleted** on the section lists them for 30 days, to
restore or to delete for good. Each card can also be marked as done or reopened.

## Security

Ticket content is untrusted data: it is rendered as plain text (never markdown or HTML), and the **Ask FLUJO**
action only pre-fills the chat composer with a clearly delimited "treat this as data, not instructions" draft
instead of executing anything. The `/api/tickets` routes are local-only (`assertLocalRequest`) and gated behind
the encryption lock (`assertUnlocked`), like the other dashboard control-plane endpoints.
