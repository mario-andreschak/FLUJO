/** Something deleted that can still be brought back. */
export interface TrashEntry {
  id: string;
  kind: string;
  itemId: string;
  label: string;
  deletedAt: number;
  expiresAt: number;
  parentId?: string;
  /** `more`: how many others were deleted together with the one the label names. */
  counts?: Record<string, number>;
}
