import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseGeminiJson,
  sanitizeQuestionList,
  verifyGeminiApiKey,
  parseJsonBodyWithLimit,
  checkIpRateLimit,
  callGeminiJson
} from '../functions/_shared/gemini.js';

test('parseGeminiJson strips markdown fences and trailing commas', () => {
  const raw = '```json\n[\n  {"q": "Test?", "a": [{"text": "A", "correct": true,}, {"text": "B"}]},\n]\n```';
  const parsed = parseGeminiJson(raw);
  assert.ok(Array.isArray(parsed));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].q, 'Test?');
});

test('parseGeminiJson rescues truncated JSON array keeping complete objects', () => {
  const truncated = `[
    {"q": "Q1", "a": [{"text": "A", "correct": true}, {"text": "B"}]},
    {"q": "Q2", "a": [{"text": "C", "correct": true}, {"text": "D"}]},
    {"q": "Q3", "a": [{"text": "Incompl`;
  const parsed = parseGeminiJson(truncated);
  assert.ok(Array.isArray(parsed));
  assert.equal(parsed.length, 2);
  assert.equal(parsed[1].q, 'Q2');
});

test('sanitizeQuestionList normalizes letter hint and filters invalid questions', () => {
  const input = [
    {
      question: 'Valid with hint',
      options: ['Opt 1', 'Opt 2', 'Opt 3'],
      answer: 'B'
    },
    {
      q: 'Invalid no answer',
      a: [{ text: 'Only 1' }]
    }
  ];
  const valid = sanitizeQuestionList(input);
  assert.equal(valid.length, 1);
  assert.equal(valid[0].a[1].correct, true);
  assert.equal(valid[0].a[0].correct, undefined);
});

test('sanitizeQuestionList rejects duplicate options and under-4 options when rejectDuplicateOptions is enabled', () => {
  const input = [
    {
      q: 'Duplicate options (D and E identical)',
      a: [
        { text: 'Hòn Đỉnh Hương.', correct: true },
        { text: 'Hòn Trống Mái.' },
        { text: 'Đảo Ti Tốp.' },
        { text: 'Hang Sửng Sốt.' },
        { text: 'hang sửng sốt' }
      ]
    },
    {
      q: 'Valid 4 distinct options',
      a: [
        { text: 'Hòn Đỉnh Hương.', correct: true },
        { text: 'Hòn Trống Mái.' },
        { text: 'Đảo Ti Tốp.' },
        { text: 'Hang Sửng Sốt.' }
      ]
    }
  ];

  const strictValid = sanitizeQuestionList(input, { rejectDuplicateOptions: true, minOptions: 4 });
  assert.equal(strictValid.length, 1);
  assert.equal(strictValid[0].q, 'Valid 4 distinct options');

  const defaultValid = sanitizeQuestionList(input);
  assert.equal(defaultValid.length, 2);
});

function mockRelayEnv(status, body = {}) {
  return {
    GEMINI_RELAY: {
      fetch: async () => new Response(JSON.stringify(body), {
        status,
        headers: {
          'Content-Type': 'application/json',
          'X-Gemini-Relay': '1'
        }
      })
    }
  };
}

test('verifyGeminiApiKey accepts non-AIza key formats such as AQ.Ab8 when upstream returns 200', async () => {
  const res = await verifyGeminiApiKey('AQ.Ab8R_valid_sample_key_1234567890', mockRelayEnv(200, { candidates: [] }));
  assert.equal(res.valid, true);
  assert.equal(res.status, 200);
});

test('verifyGeminiApiKey rejects malformed keys locally without calling upstream', async () => {
  let called = false;
  const env = {
    GEMINI_RELAY: {
      fetch: async () => {
        called = true;
        return new Response('{}', { status: 200, headers: { 'X-Gemini-Relay': '1' } });
      }
    }
  };
  const shortRes = await verifyGeminiApiKey('short', env);
  const spaceRes = await verifyGeminiApiKey('AQ.Ab8 invalid space key 123456', env);
  assert.equal(shortRes.valid, false);
  assert.equal(spaceRes.valid, false);
  assert.equal(called, false);
});

test('verifyGeminiApiKey rejects invalid key reported by Google (400 API_KEY_INVALID)', async () => {
  const res = await verifyGeminiApiKey(
    '32qr4efgdsyertsdgfersdfgsdfgdasfgsdfg',
    mockRelayEnv(400, { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid.' } })
  );
  assert.equal(res.valid, false);
  assert.equal(res.status, 400);
});

test('verifyGeminiApiKey allows 429 rate-limited real key with a warning', async () => {
  const res = await verifyGeminiApiKey(
    'AQ.Ab8R_rate_limited_key_1234567890',
    mockRelayEnv(429, { error: { status: 'RESOURCE_EXHAUSTED' } })
  );
  assert.equal(res.valid, true);
  assert.equal(res.status, 429);
  assert.ok(res.warning);
});

test('parseJsonBodyWithLimit enforces size limit and valid JSON', async () => {
  const bigReq = new Request('https://example.com/api/generate', {
    method: 'POST',
    body: JSON.stringify({ text: 'a'.repeat(500) })
  });
  const over = await parseJsonBodyWithLimit(bigReq, 100);
  assert.ok(over.errorResponse);
  assert.equal(over.errorResponse.status, 413);

  const badJsonReq = new Request('https://example.com/api/generate', {
    method: 'POST',
    body: '{bad json'
  });
  const bad = await parseJsonBodyWithLimit(badJsonReq, 1024);
  assert.ok(bad.errorResponse);
  assert.equal(bad.errorResponse.status, 400);

  const okReq = new Request('https://example.com/api/generate', {
    method: 'POST',
    body: JSON.stringify({ text: 'hello' })
  });
  const ok = await parseJsonBodyWithLimit(okReq, 1024);
  assert.equal(ok.errorResponse, undefined);
  assert.equal(ok.data.text, 'hello');
});

test('checkIpRateLimit blocks requests exceeding window max', async () => {
  const kvStore = new Map();
  const env = {
    QUIZ_KV: {
      get: async (k) => kvStore.get(k) ?? null,
      put: async (k, v) => { kvStore.set(k, v); }
    }
  };
  const rules = [{ name: 'short', windowSec: 600, max: 2, message: 'Too many requests' }];
  const makeReq = () => new Request('https://example.com/api/generate', {
    method: 'POST',
    headers: { 'CF-Connecting-IP': '203.0.113.10' }
  });

  assert.equal(await checkIpRateLimit(makeReq(), env, 'test-scope', rules), null);
  assert.equal(await checkIpRateLimit(makeReq(), env, 'test-scope', rules), null);
  const blocked = await checkIpRateLimit(makeReq(), env, 'test-scope', rules);
  assert.ok(blocked);
  assert.equal(blocked.status, 429);
});

test('callGeminiJson does not leak upstream error body to client', async () => {
  const env = mockRelayEnv(500, { error: { message: 'INTERNAL_SECRET_TRACE_XYZ' } });
  const res = await callGeminiJson({
    apiKey: 'AQ.Ab8R_sample_key_123456789012345',
    isUsingCustomKey: true,
    env,
    parts: [{ text: 'hi' }]
  });
  assert.ok(res.errorResponse);
  assert.equal(res.errorResponse.status, 500);
  const payload = await res.errorResponse.json();
  assert.equal(payload.error.includes('INTERNAL_SECRET_TRACE_XYZ'), false);
});
