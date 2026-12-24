// A local stand-in for the FLUJO package registry: it serves the packages it is given, read-only,
// on 127.0.0.1 and a free port, so a check can install a package without the internet or an account.
// It speaks the anonymous read routes of src/backend/utils/packageRegistryClient.ts.
import { createServer } from 'node:http';

function send(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

/** The real registry has pages of this size, whatever a request asks for. */
export const PAGE_SIZE = 20;

/** `packages` maps a package id (`owner/name`) to its manifest object; setting an id again publishes a new version. */
export async function startStandInRegistry(packages = new Map()) {
  const requests = [];
  const summary = (id, manifest) => ({
    id, name: manifest.name ?? id, description: manifest.description ?? '', latestVersion: manifest.version, tags: manifest.tags ?? [],
    handle: id.split('/')[0], downloads: 0, createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    requests.push(`${request.method} ${url.pathname}`);
    if (request.method !== 'GET') return send(response, 405, { error: 'This stand-in registry is read-only.' });
    if (url.pathname === '/v1/packages') {
      const words = (url.searchParams.get('q') ?? '').toLowerCase();
      const found = [...packages].map(([id, manifest]) => summary(id, manifest))
        .filter((item) => `${item.id} ${item.name} ${item.description}`.toLowerCase().includes(words));
      const page = Number(url.searchParams.get('page') ?? 1);
      const items = found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
      if (page > 1 && items.length === 0) return send(response, 502, { error: 'Bad gateway' });
      return send(response, 200, { items, page, pageSize: PAGE_SIZE, total: found.length });
    }
    const match = /^\/v1\/packages\/([^/]+)(?:\/versions\/([^/]+)\/manifest)?$/.exec(url.pathname);
    const id = match ? decodeURIComponent(match[1]) : undefined;
    const manifest = id ? packages.get(id) : undefined;
    if (!manifest) return send(response, 404, { error: 'No such package in the stand-in registry.' });
    if (match[2] === undefined) return send(response, 200, { ...summary(id, manifest), versions: [{ version: manifest.version }] });
    if (match[2] !== 'latest' && match[2] !== manifest.version) return send(response, 404, { error: 'No such version.' });
    return send(response, 200, manifest);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    packages,
    requests,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
