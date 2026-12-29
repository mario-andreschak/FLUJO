import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest } from "next/server";
import { assertUnlocked } from "@/utils/encryption/lockGate";
import { mcpService } from "@/backend/services/mcp";
import { createLogger } from "@/utils/logger";
import { json } from "../../../../_helpers";
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger(
  "app/api/mcp/servers/[name]/stdio-oauth/confirm/route",
);
type RouteContext = { params: Promise<{ name: string }> };

async function POST_handler(request: NextRequest, { params }: RouteContext) {
  const locked = await assertUnlocked();
  if (locked) return locked;

  try {
    const { name } = await params;
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const body = jsonBody.value as { sessionId?: unknown };
    if (typeof body.sessionId !== "string" || !body.sessionId) {
      return json({ error: "sessionId is required." }, 400);
    }

    // Return the backend-stored URL after accepting the elicitation; do not
    // trust a URL echoed back from the browser.
    const prompt = await mcpService.confirmExternalAuthorization(
      name,
      body.sessionId,
    );
    return json(prompt, 200);
  } catch (error) {
    log.warn("Failed to confirm stdio OAuth authorization", error);
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to confirm authorization.",
      },
      409,
    );
  }
}

export const POST = withWorkspaceRoute(POST_handler);
