/** A view of an app that a person keeps on the dashboard, and how it begins when somebody looks at it. */
export interface DashboardTile {
  id: string;
  serverName: string;
  uri: string;
  name?: string;
  /** Tells it from other open views of its app. */
  number: number;
  /** What it calls itself. */
  title?: string;
  /** The chat in which it began, and the one it talks to. */
  beganIn?: string;
  chatId?: string;
  /** The tool whose answer it shows. It only reads, so it is asked again. */
  ask?: { toolName: string; args: Record<string, unknown> };
  /** The answer of a chat it shows. */
  result?: { chatId: string; messageId: string };
  /** In columns and rows. A small window shows it less wide. */
  width: number;
  height: number;
}

/** In the order in which they stand there. */
export interface Dashboard {
  tiles: DashboardTile[];
}

/** What is different in one window. What others changed meanwhile stays. */
export interface DashboardChange {
  added?: DashboardTile[];
  /** One that somebody else took off the dashboard meanwhile stays away. */
  changed?: DashboardTile[];
  removed?: string[];
  /** All tiles this window knows. */
  order?: string[];
}
