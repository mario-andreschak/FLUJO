import { z } from "zod/v4";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  validateMcpGetSkillResult,
  validateMcpListSkillsResult,
  validateMcpReadSkillDirectoryResult,
} from "./skills";

// SDK1 otherwise serializes a custom request's Zod error as InternalError.
function requestParams<Schema extends z.ZodType>(schema: Schema) {
  return schema.catch(({ error }) => {
    throw new McpError(ErrorCode.InvalidParams, "Invalid Skills request parameters.", {
      issues: error.issues.map(({ path, message }) => ({ path, message })),
    });
  });
}

/** Request schemas shared by client and proxy adapters. */
export const McpListSkillsRequestSchema = z.object({
  method: z.literal("skills/list"),
  params: requestParams(z.object({ cursor: z.string().optional() }).optional()),
});

export const McpGetSkillRequestSchema = z.object({
  method: z.literal("skills/get"),
  params: requestParams(z.object({ uri: z.string().min(1) })),
});

export const McpReadSkillDirectoryRequestSchema = z.object({
  method: z.literal("resources/directory/read"),
  params: requestParams(z.object({ uri: z.string().min(1), cursor: z.string().optional() })),
});

export const McpListSkillsResultSchema = z
  .unknown()
  .transform((value) => validateMcpListSkillsResult(value));
export const McpGetSkillResultSchema = z
  .unknown()
  .transform((value) => validateMcpGetSkillResult(value));
export const McpReadSkillDirectoryResultSchema = z
  .unknown()
  .transform((value) => validateMcpReadSkillDirectoryResult(value));

/**
 * The negotiating MCP client checks `resultType` itself and removes it before
 * a result schema runs, so only a complete result arrives without one.
 */
function receivedComplete(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return "resultType" in value ? value : { ...value, resultType: "complete" };
}

/** Result schemas for `client.request`: what FLUJO's MCP client hands over. */
export const McpListSkillsReceivedSchema = z
  .unknown()
  .transform((value) => validateMcpListSkillsResult(receivedComplete(value)));
export const McpGetSkillReceivedSchema = z
  .unknown()
  .transform((value) => validateMcpGetSkillResult(receivedComplete(value)));
export const McpReadSkillDirectoryReceivedSchema = z
  .unknown()
  .transform((value) => validateMcpReadSkillDirectoryResult(receivedComplete(value)));
