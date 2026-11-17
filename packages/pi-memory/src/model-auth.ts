/**
 * Resolve the session model together with its credentials for background
 * model calls. The session model is already driving the conversation, so its
 * credentials are known to work; if the provider call still fails, callers
 * surface the error.
 */
export type SessionModel = {
  model: any;
  apiKey?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
};

export async function resolveSessionModel(ctx: {
  model: unknown;
  modelRegistry: { getApiKeyAndHeaders(model: unknown): Promise<any> };
}): Promise<SessionModel | undefined> {
  if (!ctx.model) return undefined;
  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(ctx.model);
  const model = auth.baseUrl ? { ...(ctx.model as object), baseUrl: auth.baseUrl } : ctx.model;
  return {
    model,
    apiKey: auth.apiKey as string | undefined,
    headers: auth.headers as Record<string, string> | undefined,
    env: auth.env as Record<string, string> | undefined,
  };
}
