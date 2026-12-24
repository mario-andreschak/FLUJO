export interface ReferenceFile {
  path: string;
  name: string;
  isDirectory: boolean;
}

/** One line of the file search: the best matches so far, replacing the line before it. */
export interface ReferenceFileMatches {
  items: ReferenceFile[];
  /** More files match than `items` holds. */
  more: boolean;
  /** The search has looked everywhere. */
  done: boolean;
}
