import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetReadDenied } from '@/app/api/fleet/_access';
import { watchMachineMatters } from '@/backend/services/fleet/askForMatters';
import { recentFleetEvents, startFleetEvents, subscribeFleetEvents } from '@/backend/services/fleet/events';
import { watchMachines } from '@/backend/services/fleet/watching';
import type { FleetEvent } from '@/shared/types/fleet';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet events belong to the installation, never to a workspace.

export const dynamic = 'force-dynamic';

const KEEPALIVE_MS = 15_000;
/** The page's EventSource opens the next stream by itself. */
const STREAM_MS = 10 * 60_000;

const frame = (event: FleetEvent) => `event: fleet\ndata: ${JSON.stringify(event)}\n\n`;

/**
 * GET /api/fleet/events: live fleet events (`FleetEvent`) as server-sent events (`event: fleet`). `?after=<id>` first
 * sends the kept events that came after that one, or everything kept but the calls between machines when that one is
 * not kept any more. While a page listens, FLUJO also asks the linked machines how they are (`watching.ts`) and
 * what waits for the person there (`askForMatters.ts`).
 */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  await startFleetEvents();
  const after = new URL(request.url).searchParams.get('after');
  const encoder = new TextEncoder();
  let stop: () => void = () => undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const send = (text: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      const unsubscribe = subscribeFleetEvents(event => send(frame(event)));
      const unwatch = [watchMachines(), watchMachineMatters()];
      const keepalive = setInterval(() => send(': ping\n\n'), KEEPALIVE_MS);
      const window = setTimeout(() => stop(), STREAM_MS);
      stop = () => {
        if (!open) return;
        open = false;
        unsubscribe();
        unwatch.forEach(end => end());
        clearInterval(keepalive);
        clearTimeout(window);
        request.signal.removeEventListener('abort', stop);
        try {
          controller.close();
        } catch {
          // The page already went away; nothing is left to close.
        }
      };
      request.signal.addEventListener('abort', stop, { once: true });
      send(': open\n\n');
      if (after) {
        const recent = recentFleetEvents(500);
        const index = recent.findIndex(event => event.id === after);
        for (const event of recent.slice(index + 1)) if (index !== -1 || event.kind !== 'rpc') send(frame(event));
      }
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
  });
}

export const GET = withWorkspaceRoute(GET_handler);
