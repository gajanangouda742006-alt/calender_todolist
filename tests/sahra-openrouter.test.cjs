const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveOpenRouterConfig,
  requestOpenRouterReply,
} = require('../backend/services/sahra-openrouter');

test('uses OpenRouter free model defaults and supports the existing AI_API_KEY name', () => {
  assert.equal(resolveOpenRouterConfig({}), null);

  const config = resolveOpenRouterConfig({ AI_API_KEY: 'test-key' });
  assert.equal(config.apiUrl, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(config.model, 'openrouter/free');
  assert.equal(config.apiKey, 'test-key');
});

test('sends bounded conversation context to OpenRouter and returns its natural-language reply', async () => {
  let requestUrl;
  let requestOptions;
  const history = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    text: `message ${index}`,
  }));
  const reply = await requestOpenRouterReply({
    message: 'Explain how DaySync goals work.',
    conversationHistory: history,
    context: { goals: [{ title: 'Read more', progress: 25 }] },
    env: { OPENROUTER_API_KEY: 'test-key', OPENROUTER_MODEL: 'openrouter/free' },
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'Goals help you track targets and progress.' } }] }),
      };
    },
  });

  assert.equal(reply, 'Goals help you track targets and progress.');
  assert.equal(requestUrl, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(requestOptions.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(requestOptions.body);
  assert.equal(body.model, 'openrouter/free');
  assert.equal(body.messages.length, 10);
  assert.equal(body.messages.at(-1).content, 'Explain how DaySync goals work.');
  assert.match(body.messages[0].content, /verified feature guide/);
  assert.match(body.messages[0].content, /"title":"Read more"/);
});

test('rejects non-OpenRouter endpoints rather than sending the server key elsewhere', () => {
  assert.throws(
    () => resolveOpenRouterConfig({
      AI_API_KEY: 'test-key',
      AI_API_URL: 'https://example.invalid/v1/chat/completions',
    }),
    /OpenRouter chat completions endpoint/
  );
});

test('returns a friendly rate-limit error without retrying', async () => {
  let requestCount = 0;
  await assert.rejects(
    requestOpenRouterReply({
      message: 'Hello',
      env: { OPENROUTER_API_KEY: 'test-key' },
      fetchImpl: async () => {
        requestCount += 1;
        return { ok: false, status: 429 };
      },
    }),
    (error) => error.statusCode === 503 && /rate-limiting/.test(error.message)
  );
  assert.equal(requestCount, 1);
});
