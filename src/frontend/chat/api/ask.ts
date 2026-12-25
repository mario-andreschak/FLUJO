/** One request to the server. The error of a refusal has its status. */
export type Ask = <Value>(
  path: string, method?: string, body?: unknown, signal?: AbortSignal,
) => Promise<Value>;
