/**
 * The two optional arguments of `start_subflow_*` and `call_subflow_*` that hand
 * a to-do list down to the child (#1706 step 6). Deterministic, so the offered
 * tool set stays byte-identical turn to turn.
 */
export const HANDED_DOWN_CHECKLIST_PROPERTIES = {
  checklist: {
    type: 'array',
    items: { type: 'string' },
    description: 'Optional to-do items for the child: its todo list starts with them, one item of your own list follows its progress ("2 of 4 done by …"), and items it leaves open come back with its result.',
  },
  todoItem: {
    type: 'string',
    description: 'Optional: the item of your own todo list this child works on (its text or its number). Without it a new item for the child is added.',
  },
} as const;
