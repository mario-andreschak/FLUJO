import type { BackupJob } from '@/shared/types/backup';

export const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;

export const job = (change: Partial<BackupJob> = {}): BackupJob => ({
  id: 'b1', kind: 'backup', state: 'finished', createdAt: Date.UTC(2026, 11, 24, 9), selections: ['flows'],
  fileName: 'flujo-backup-2026-12-24.zip', bytesDone: 0, bytesTotal: 0, leftOut: [], ...change,
});

/** A FLUJO that keeps backups and takes files in parts. */
export function serve(backups: BackupJob[]) {
  const server = {
    backups,
    calls: [] as Array<{ method: string; url: URL; body: unknown }>,
    received: new Map<string, number>(),
    start: (body: { from?: unknown }): Response => {
      const next = job({ id: `started-${server.backups.length}`, state: 'running', kind: body.from ? 'restore' : 'backup' });
      server.backups = [next, ...server.backups];
      return answer({ backup: next }, 202);
    },
    put: (_url: URL): Response | undefined => undefined,
  };
  global.fetch = jest.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = init.method ?? 'GET';
    server.calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body });
    if (url.pathname.startsWith('/api/uploads/')) {
      if (method === 'DELETE') { server.received.delete(url.pathname); return answer(undefined, 204); }
      const refused = server.put(url);
      if (refused) return refused;
      const arrived = Number(url.searchParams.get('offset')) + (init.body as Blob).size;
      const received = Math.max(server.received.get(url.pathname) ?? 0, arrived);
      server.received.set(url.pathname, received);
      return answer({ received });
    }
    if (url.pathname === '/api/backups' && method === 'POST') return server.start(JSON.parse(String(init.body)));
    if (url.pathname === '/api/backups') return answer({ backups: [...server.backups] });
    if (method === 'DELETE') { server.backups = server.backups.filter(({ id }) => !url.pathname.endsWith(id)); return answer(undefined, 204); }
    return answer({ backup: server.backups[0] }, 202);
  }) as unknown as typeof fetch;
  return server;
}
