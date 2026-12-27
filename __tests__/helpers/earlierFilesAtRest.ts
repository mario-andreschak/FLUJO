type Keepers = Map<string, { close(): Promise<void> }>;

/**
 * FLUJO keeps how files were before a call in a database that stays open. Windows deletes no open file, so this comes
 * before a test removes its data folder. The next call opens a new one.
 */
export async function letGoOfEarlierFiles(): Promise<void> {
  const keepers = (globalThis as { __flujoEarlierFiles?: Keepers }).__flujoEarlierFiles;
  const open = [...keepers?.values() ?? []];
  keepers?.clear();
  await Promise.all(open.map(keeper => keeper.close()));
}
