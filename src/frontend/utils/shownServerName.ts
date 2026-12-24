/** The name a person sees for the app saved as `name`: "<app> · <machine>" for one of another machine. */
export function shownServerName(servers: ReadonlyArray<{ name: string; shownName?: string }> | undefined, name: string): string {
  return servers?.find((server) => server.name === name)?.shownName || name;
}
