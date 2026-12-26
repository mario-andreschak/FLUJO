import { withWorkspaceRoute } from '@/app/api/_workspace';
import type { NextRequest } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { mcpService } from '@/backend/services/mcp';
import { decodeSkillPlaces, encodeSkillPlaces, firstSkillPlaces, readSkillPages } from '@/backend/services/mcp/standaloneSkillPages';
import {
  decodeStandaloneSkillResource,
  rewriteMcpSkillEntryForStandalone,
} from '@/backend/services/mcp/standaloneSkills';
import { json } from '@/app/api/mcp/_helpers';
import { McpListSkillsResultSchema } from '@/shared/types/mcp';
import { assertBundledFlujoWorkloadAction, BundledFlujoWorkloadError } from '@/backend/services/security/bundledFlujoWorkload';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

async function GET_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;

  const allow = () => assertBundledFlujoWorkloadAction('listSkills', 'GET', '/api/mcp/flujo/skills');
  try {
    await allow();
    const cursor = request.nextUrl.searchParams.get('cursor');
    const places = cursor ? decodeSkillPlaces(cursor) : await firstSkillPlaces();
    if (!places) return json({ error: 'Unknown cursor.' }, 400);
    const { skills, next } = await readSkillPages(places, request.signal);
    await allow();
    return json(McpListSkillsResultSchema.parse({
      resultType: 'complete',
      skills,
      ...(next.length > 0 ? { nextCursor: encodeSkillPlaces(next) } : {}),
    }), 200);
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) return error.response;
    return json(
      {
        error: error instanceof Error
          ? error.message
          : 'The standalone MCP Skill catalog is malformed.',
      },
      502,
    );
  }
}

async function POST_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;

  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body: { uri?: unknown } = jsonBody.value as { uri?: unknown };

  const uri = typeof body.uri === 'string' ? body.uri.trim() : '';
  if (!uri) return json({ error: 'A standalone Skill URI is required.' }, 400);

  try {
    const decoded = decodeStandaloneSkillResource(uri);
    if (decoded.resourceUri !== decoded.skillUri) {
      return json({ error: 'skills/get requires a top-level SKILL.md URI.' }, 400);
    }
    await assertBundledFlujoWorkloadAction('getSkill', 'POST', '/api/mcp/flujo/skills', { uri });
    const result = await mcpService.getServerSkill(decoded.serverName, decoded.skillUri);
    await assertBundledFlujoWorkloadAction('getSkill', 'POST', '/api/mcp/flujo/skills', { uri });
    if (!result.success || !result.data) {
      return json(refusalOf(result, 'MCP Skill not found.'), result.statusCode || 502);
    }
    const skill = rewriteMcpSkillEntryForStandalone(
      decoded.serverName,
      result.data.skill,
    );
    if (skill.uri !== decoded.transportUri) {
      return json({ error: 'Standalone Skill identity did not match its source.' }, 400);
    }
    return json({
      ...result.data,
      skill,
    }, 200);
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) return error.response;
    return json(
      { error: error instanceof Error ? error.message : 'Invalid standalone Skill URI.' },
      400,
    );
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
