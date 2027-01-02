/**
 * Chat-completions request compatibility for the January 2027 text-model
 * retirement. The existing defaults stay unchanged until the operator
 * explicitly selects and accepts a replacement model.
 */
type ChatSurface = 'shared' | 'agent' | 'publish-explain';

export function resolveOpenAiChatModel(surface: ChatSurface, env: NodeJS.ProcessEnv = process.env): string {
  switch (surface) {
    case 'shared': return env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
    case 'agent': return env.OPENAI_AGENT_MODEL?.trim() || 'gpt-4o';
    case 'publish-explain': return env.OPENAI_PUBLISH_EXPLAIN_MODEL?.trim() || 'gpt-4o';
  }
}

export function openAiChatGenerationOptions(model: string, maxTokens: number, temperature?: number) {
  // Luna's Chat Completions function calling requires reasoning_effort=none.
  // Other existing model contracts remain deliberately unchanged.
  const sampling = temperature === undefined ? {} : { temperature };
  return model === 'gpt-6-luna'
    ? { max_completion_tokens: maxTokens, reasoning_effort: 'none' as const, ...sampling }
    : { max_tokens: maxTokens, ...sampling };
}
