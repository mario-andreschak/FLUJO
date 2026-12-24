/** Why FLUJO said no: its status, and its own word for the reason when it has one. */
export class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'RequestError';
  }
}

export async function request<Answer>(address: string, method = 'GET', body?: unknown): Promise<Answer> {
  const response = await fetch(address, {
    method,
    cache: 'no-store',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const answer = await response.json().catch(() => ({})) as { error?: string; code?: string };
  if (!response.ok) throw new RequestError(answer.error ?? `HTTP ${response.status}`, response.status, answer.code);
  return answer as Answer;
}
