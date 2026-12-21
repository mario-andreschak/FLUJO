# A React Flow graph that keeps no node state gives every node its width and height

React Flow shows a node only once it knows the node's size. It learns the size
by measuring the node and reporting it through `onNodesChange`; a graph that
derives its nodes on every render and handles no node changes never takes that
report, so its nodes stay hidden. The Ultrateam graph showed only its machine
boxes, with no members and no lines, until each member node got `width` and
`height` (#1870). A read-only graph built from data sets `width` and `height`
on every node.

Enforced by:
- `__tests__/frontend/components/UltrateamTeamView.test.tsx`
