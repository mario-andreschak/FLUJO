import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest } from "next/server";
import { assertUnlocked } from "@/utils/encryption/lockGate";
import { mcpService } from "@/backend/services/mcp";
import { createLogger } from "@/utils/logger";
import { json } from "../../../../_helpers";
import { readJsonBody, readJsonBodyOr } from '@/utils/http/jsonBody';

const log = createLogger("app/api/mcp/servers/[name]/stdio-oauth/start/route");
type RouteContext = { params: Promise<{ name: string }> };

async function POST_handler(request: NextRequest, { params }: RouteContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;

  try {
    const { name } = await params;
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const body = jsonBody.value as { authorizationId?: unknown };
    if (
      typeof body.authorizationId !== "string" ||
      body.authorizationId.length === 0
    ) {
      return json({ error: "authorizationId is required." }, 400);
    }

    // The service reconnects when needed and immediately refreshes the
    // read-only status before start, so only an ID from that latest result can
    // reach the custom method. Keeping that check in one place avoids a
    // disconnect race between this route and the reconnecting service.
    const prompt = await mcpService.prepareExternalAuthorization(
      name,
      body.authorizationId,
      { signal: request.signal },
    );
    return json(prompt, 200);
  } catch (error) {
    log.warn("Failed to prepare stdio OAuth authorization", error);
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to prepare authorization.",
      },
      502,
    );
  }
}

async function DELETE_handler(request: NextRequest, { params }: RouteContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;

  const { name } = await params;
  const body = (await readJsonBodyOr(request, {})) as { sessionId?: unknown; action?: unknown } | null;
  const sessionId = typeof body?.sessionId === "string" ? body.sessionId : undefined;
  const action: "cancel" | "decline" = body?.action === "decline" ? "decline" : "cancel";

  if (action === "decline") {
    if (!sessionId)
      return json({ error: "sessionId is required to decline." }, 400);
    return json(
      { declined: await mcpService.declineExternalAuthorization(name, sessionId) },
      200,
    );
  }
  return json(
    { cancelled: await mcpService.cancelExternalAuthorization(name, sessionId) },
    200,
  );
}

export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
