# A React Flow graph that keeps no node state gives every node its width and height, and every connected node its handles

React Flow shows a node only once it knows the node's size. It learns the size
by measuring the node and reporting it through `onNodesChange`; a graph that
derives its nodes on every render and handles no node changes never takes that
report, so its nodes stay hidden. The same holds for handles: a new node object
without `measured` drops the handles React Flow measured, so the lines vanish as
soon as the nodes are rebuilt (during the replay, on every frame). The Ultrateam
graph showed only its machine boxes until each member node got `width` and
`height`, and lost its lines while playing until each member declared its
`handles` (#1870). A read-only graph built from data sets `width` and `height`
on every node and `handles` on every node a line connects.

Enforced by:
- `__tests__/frontend/components/UltrateamTeamView.test.tsx`
