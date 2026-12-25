const SHARD_COUNT = 4;
const MODEL_NAME_RE = /^[a-z0-9._-]{3,64}$/i;
const MAX_RELAY_BODY_CHARS = 16 * 1024 * 1024;

export class GeminiUsRelay {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const model = (request.headers.get('X-Gemini-Model') || '').trim();
    const apiKey = (request.headers.get('X-Gemini-Key') || '').trim();

    if (request.method !== 'POST' || !MODEL_NAME_RE.test(model) || !apiKey) {
      return new Response(JSON.stringify({ error: 'Yêu cầu relay không hợp lệ.' }), {
        status: 400,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Gemini-Relay': '1'
        }
      });
    }

    const bodyText = await request.text();
    if (!bodyText || bodyText.length > MAX_RELAY_BODY_CHARS) {
      return new Response(JSON.stringify({ error: 'Dữ liệu relay vượt quá giới hạn cho phép.' }), {
        status: 413,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Gemini-Relay': '1'
        }
      });
    }

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const upstream = await fetch(geminiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: bodyText
    });

    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'Content-Type': upstream.headers.get('Content-Type') || 'application/json; charset=utf-8',
        'X-Gemini-Relay': '1'
      }
    });
  }
}

export default {
  async fetch(request, env) {
    const shardIdx = Math.floor(Math.random() * SHARD_COUNT);
    const id = env.GEMINI_US_DO.idFromName(`wnam-${shardIdx}`);
    const stub = env.GEMINI_US_DO.get(id, { locationHint: 'wnam' });
    return stub.fetch(request);
  }
};
