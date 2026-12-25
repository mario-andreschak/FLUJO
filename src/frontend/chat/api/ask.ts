/** One request to the server. The error of a refusal has its status. */
export type Ask = <Value>(
  path: string, method?: string, body?: unknown, headers?: HeadersInit, signal?: AbortSignal,
) => Promise<Value>;
