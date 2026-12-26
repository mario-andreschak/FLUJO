import { withWorkspaceRoute } from '@/app/api/_workspace';
import { createLogger } from '@/utils/logger';
import { isLocalModelsEnabled, isOnThisComputer } from '@/utils/paths';
import { probeCapability } from '@/backend/services/ollama/capability';
import { findOllama, isReachable, listTags, listWholeContextModels } from '@/backend/services/ollama';
import { loadingNow } from '@/backend/services/ollama/loading';

const log = createLogger('app/api/local-models/capability/route');

// Node runtime: probes hardware (os) and may spawn nvidia-smi, neither available
// on the edge runtime.
export const runtime = 'nodejs';

/**
 * GET /api/local-models/capability
 *
 * Reports whether local models (Ollama) are available and what model suits this
 * machine, so that connecting an AI can offer to load one with a click. Read-only and secret-free, so it is intentionally NOT behind the
 * encryption unlock gate — it can run on first launch before encryption is set up.
 */
async function GET_handler(_request: Request) {
  try {
    const ollamaUrl = await findOllama();
    const [capability, reachable] = await Promise.all([probeCapability(), isReachable(ollamaUrl)]);
    // Only list installed models when the server is actually up.
    const [installedModels, wholeContext] = reachable
      ? await Promise.all([listTags(ollamaUrl).then((tags) => tags.map((t) => t.name)), listWholeContextModels(ollamaUrl)])
      : [[], []];

    return new Response(
      JSON.stringify({
        // Offer the local-model flow when Ollama answers, or when an endpoint
        // is configured (FLUJO_OLLAMA_URL) even if it is still starting.
        enabled: reachable || isLocalModelsEnabled(),
        ollamaReachable: reachable,
        ollamaUrl,
        isOllamaHere: isOnThisComputer(ollamaUrl),
        ...capability,
        installedModels,
        wholeContext,
        loading: loadingNow(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    log.error('Error handling GET request', error);
    return new Response(JSON.stringify({ error: 'Failed to probe local-model capability' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export function GET(): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request): ReturnType<typeof GET_workspaceRoute>;
export function GET(request: Request = new Request('http://localhost/')) {
  return GET_workspaceRoute(request);
}
