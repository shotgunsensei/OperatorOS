import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenAiProvider, getAiProvider } from '../src/lib/ai-provider.js';
import { runAgentLoop } from '../src/agent.js';
import { openAiChatGenerationOptions, resolveOpenAiChatModel } from '../src/lib/openai-chat-model.js';

test('text model selection is explicit and legacy request options remain unchanged', () => {
  assert.equal(resolveOpenAiChatModel('shared', {}), 'gpt-4o-mini');
  assert.equal(resolveOpenAiChatModel('agent', {}), 'gpt-4o');
  assert.equal(resolveOpenAiChatModel('publish-explain', {}), 'gpt-4o');
  const env = { OPENAI_MODEL: 'gpt-6-luna', OPENAI_AGENT_MODEL: ' gpt-6-luna ', OPENAI_PUBLISH_EXPLAIN_MODEL: 'gpt-6-luna' };
  for (const surface of ['shared', 'agent', 'publish-explain'] as const) {
    assert.equal(resolveOpenAiChatModel(surface, env), 'gpt-6-luna');
  }
  assert.equal(resolveOpenAiChatModel('agent', { OPENAI_MODEL: 'gpt-6-luna' }), 'gpt-4o');
  assert.deepEqual(openAiChatGenerationOptions('gpt-4o', 4096, 0.2), { max_tokens: 4096, temperature: 0.2 });
  assert.deepEqual(openAiChatGenerationOptions('gpt-6-luna', 800), { max_completion_tokens: 800, reasoning_effort: 'none' });
});

test('mocked Luna JSON completion and agent tool round trip preserve the request limits', async () => {
  const names = ['APP_ENV', 'NODE_ENV', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL',
    'OPENAI_AGENT_MODEL', 'OPERATOROS_DETERMINISTIC_PROVIDER_MODE'];
  const previous = new Map(names.map(name => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  const calls: Array<Record<string, any>> = [];
  const executed: string[] = [];
  try {
    Object.assign(process.env, { APP_ENV: 'development', NODE_ENV: 'development',
      OPENAI_API_KEY: 'synthetic-no-network', OPENAI_MODEL: 'gpt-6-luna', OPENAI_AGENT_MODEL: 'gpt-6-luna' });
    delete process.env.OPENAI_BASE_URL;
    delete process.env.OPERATOROS_DETERMINISTIC_PROVIDER_MODE;
    globalThis.fetch = (async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      assert.equal(url, 'https://api.openai.com/v1/chat/completions');
      const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : '')));
      calls.push(body);
      assert.equal(body.model, 'gpt-6-luna');
      assert.equal(body.reasoning_effort, 'none');
      assert.equal('max_tokens' in body, false);
      if (calls.length === 1) {
        assert.equal(body.max_completion_tokens, 17);
        assert.equal(body.temperature, 0.1);
        assert.deepEqual(body.response_format, { type: 'json_object' });
        return Response.json({ choices: [{ message: { content: '{"result":"synthetic"}' } }], usage: { total_tokens: 9 } });
      }
      assert.equal(body.max_completion_tokens, 4096);
      assert.equal(body.tool_choice, 'auto');
      assert.ok(body.tools.some((tool: any) => tool.function.name === 'run_verify'));
      if (calls.length === 2) {
        return Response.json({ id: 'synthetic-1', object: 'chat.completion', created: 1, model: 'gpt-6-luna',
          choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
            tool_calls: [{ id: 'synthetic-tool', type: 'function', function: { name: 'read_file', arguments: '{"path":"demo.txt"}' } }] } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
      }
      assert.equal(calls.length, 3);
      assert.ok(body.messages.some((message: any) => message.role === 'tool' && message.tool_call_id === 'synthetic-tool'));
      return Response.json({ id: 'synthetic-2', object: 'chat.completion', created: 2, model: 'gpt-6-luna',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Synthetic completion' } }],
        usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 } });
    }) as typeof fetch;
    const provider = getAiProvider();
    assert.ok(provider instanceof OpenAiProvider);
    const completion = await provider.complete({ systemPrompt: 'Synthetic JSON system', userPrompt: 'Synthetic input',
      maxTokens: 17, temperature: 0.1, responseFormat: 'json' });
    assert.equal(completion.text, '{"result":"synthetic"}');
    assert.equal(completion.model, 'gpt-6-luna');
    assert.equal(completion.tokenCount, 9);
    const result = await runAgentLoop('Synthetic goal', 'synthetic-profile', { maxIterations: 2 }, async () => {}, async (name, args) => {
      assert.equal(name, 'read_file');
      assert.deepEqual(args, { path: 'demo.txt' });
      executed.push(name);
      return { success: true, output: 'Synthetic file contents' };
    });
    assert.equal(result.success, true);
    assert.equal(result.totalTokens, 35);
    assert.deepEqual(executed, ['read_file']);
    assert.equal(calls.length, 3);
    delete process.env.OPENAI_API_KEY;
    await assert.rejects(getAiProvider().complete({ systemPrompt: '', userPrompt: '' }), { code: 'AI_PROVIDER_DISABLED' });
    assert.equal(calls.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});
