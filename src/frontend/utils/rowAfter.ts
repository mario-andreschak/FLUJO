/** The row that takes the place of those that go away: the one after them, or the last one left. */
export const rowAfter = <Row>(rows: readonly Row[], isGoing: (row: Row) => boolean): Row | undefined =>
  rows[rows.findLastIndex(isGoing) + 1] ?? rows.findLast(row => !isGoing(row));
