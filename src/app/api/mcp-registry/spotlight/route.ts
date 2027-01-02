import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { readSpotlightServers, refreshSpotlightServers } from '@/backend/services/spotlight';

const log = createLogger('app/api/mcp-registry/spotlight/route');

/**
 * GET /api/mcp-registry/spotlight — return the curated-server list as it was
 * last read. Asks the registry only while nothing of it was ever read; 502
 * when the registry does not answer then.
 */
async function GET_handler(_request: Request) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const cache = await readSpotlightServers();
    return NextResponse.json({ success: true, cache });
  } catch (error) {
    log.error('Failed to load the spotlight servers', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 502 }
    );
  }
}

/**
 * POST /api/mcp-registry/spotlight — manually refresh the curated list from
 * the registry (the UI's Refresh button) and return the updated cache.
 */
async function POST_handler(_request: Request) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const cache = await refreshSpotlightServers();
    return NextResponse.json({ success: true, cache });
  } catch (error) {
    log.error('Spotlight refresh failed', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 502 }
    );
  }
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
const POST_workspaceRoute = withWorkspaceRoute(POST_handler);
export function POST(): ReturnType<typeof POST_workspaceRoute>;
export function POST(request: Request): ReturnType<typeof POST_workspaceRoute>;
export function POST(request: Request = new Request('http://localhost/')) {
  return POST_workspaceRoute(request);
}
