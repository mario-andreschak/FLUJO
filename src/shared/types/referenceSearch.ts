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

/** Something one can name in a message: a tool of an app by its name, or a resource by its address. */
export interface AppPart {
  kind: 'tool' | 'resource';
  id: string;
  name: string;
  about?: string;
}

/** One line of what the connected apps can do. */
export interface AppParts {
  app: string;
  parts: AppPart[];
}
