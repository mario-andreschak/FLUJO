/** A scripted `fetch` for provider adapter tests: each call is matched against the routes in order, and recorded. */

export interface SeenCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

export type Reply = Response | ((call: SeenCall) => Response | Promise<Response>);

export interface FakeRoute {
  method: string;
  match: RegExp;
  reply: Reply;
  /** How often the route may answer; it answers forever when left out. */
  times?: number;
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export function installFakeFetch(routes: FakeRoute[]): { calls: SeenCall[]; restore: () => void } {
  const original = global.fetch;
  const calls: SeenCall[] = [];
  const left = routes.map((route) => ({ ...route, left: route.times ?? Number.POSITIVE_INFINITY }));
  global.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    let body: unknown;
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    const call = { method, url, headers, body };
    calls.push(call);
    const route = left.find((candidate) => candidate.left > 0 && candidate.method === method && candidate.match.test(url));
    if (!route) throw new Error(`No fake answer for ${method} ${url}`);
    route.left -= 1;
    const reply = typeof route.reply === 'function' ? await route.reply(call) : route.reply.clone();
    return reply;
  }) as typeof fetch;
  return { calls, restore: () => { global.fetch = original; } };
}

export function recordingJournal() {
  const entries: string[] = [];
  const resources: Record<string, string> = {};
  return {
    entries,
    resources,
    journal: {
      before: async (key: string) => { entries.push(`before ${key}`); },
      after: async (key: string, made?: Record<string, string>) => { entries.push(`after ${key}`); Object.assign(resources, made); },
      progress: () => undefined,
    },
  };
}
