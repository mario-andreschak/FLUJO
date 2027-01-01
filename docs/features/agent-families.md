# Agents that talk to each other and share to-do lists

When an agent starts other agents (children, background subflows or helpers), they form one family. Since #1706 the
whole family can talk, and a parent can hand a to-do list down to a child and watch it get done. There is nothing to
switch on: every agent that has children, is a child or is a helper can do this.

## Talking

- **Brothers and sisters talk.** Children of the same parent see each other in `subflow_list` and send each other
  messages with `subflow_send_message`, by name (the agent's own name, as the list shows it). Before, a child could only
  write to its parent.
- **Everyone at once.** The target `"family"` sends one message to every agent of the family that is still working.
  Writing `@name` in the text points at someone: that agent reads "mentioning you" in the message, and its chat shows "with a mention" above it.
- **Did it arrive?** Each message gets a receipt: "queued" until the other agent has read it, then "delivered" with the
  time. A message to an agent that ended before reading it shows "not_delivered". `subflow_list` shows the latest
  receipt for each agent.
- **A helper that is done can go on.** A message to a child, brother or sister that has ended starts it again, with
  everything it knew, and its answer comes back. One that was stopped stays stopped.
- **Results come back.** When a child ends, its final answer reaches its parent as "Result from …", helpers included.

In the chat, a message between agents shows as "Message from _name_", a final answer as "Result from _name_".

## Handing down a to-do list

A parent can give a child a short to-do list when it starts it (`checklist` on `start_subflow_*`, `call_subflow_*` and
helpers). The child's own to-do list starts with those items, and the child can tick them off even when its step's
to-do list switch is off. One item of the parent's list follows the child, and the parent sees its list too, also
without the switch:

- the live checklist in **Details → Progress** shows, for example, "Research the market" with "researcher: 2 of 4 done" (and the parent agent sees "(2 of 4 done by researcher)" in its own list);
- the item is ticked once the child finished everything;
- items the child left open come back with its result ("Unfinished checklist items: …"), so the parent can pick them up.

The technical details, with every tool and argument, are in [Communication between agents in one
family](../SUBFLOW_COMMUNICATION.md).
