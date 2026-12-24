export async function jsonOf<Value>(response: Response): Promise<Value> {
  const body = await response.json().catch(() => null) as (Value & { error?: unknown }) | null;
  if (response.ok && body) return body;
  const { status } = response;
  throw Object.assign(new Error(typeof body?.error === 'string' ? body.error : `HTTP ${status}`), { status });
}

export const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
