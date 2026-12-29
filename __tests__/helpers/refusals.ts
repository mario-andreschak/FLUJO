/** What a refusal says, whether it comes in FLUJO's own form or in the one that programs for OpenAI read. */
export async function refusalIn(response: Response): Promise<Record<string, unknown> & { error: string }> {
  const body = await response.json() as { error: string | { message: string } };
  return { ...body, error: typeof body.error === 'string' ? body.error : body.error.message };
}
