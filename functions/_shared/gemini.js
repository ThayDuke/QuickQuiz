const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_GEMINI_MODELS = [
  'gemini-3.5-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite'
];

function buildModelChain(primaryModel) {
  return [...new Set([primaryModel, ...FALLBACK_GEMINI_MODELS].filter(Boolean))];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8'
};

export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: JSON_HEADERS
  });
}

export function resolveApiKey(customApiKey, env) {
  const cleanCustom = typeof customApiKey === 'string' ? customApiKey.trim() : '';
  if (cleanCustom.length > 0) {
    return { apiKey: cleanCustom, isUsingCustomKey: true };
  }

  const envKey = String(env?.GEMINI_API_KEY || '').trim();
  return { apiKey: envKey, isUsingCustomKey: false };
}

async function requestGeminiModel(model, apiKey, parts, temperature, env) {
  const payload = JSON.stringify({
    contents: [{ parts }],
    generationConfig: {
      temperature,
      responseMimeType: 'application/json'
    }
  });

  if (env?.GEMINI_RELAY && typeof env.GEMINI_RELAY.fetch === 'function') {
    try {
      const relayRes = await env.GEMINI_RELAY.fetch('https://gemini-relay.internal/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Gemini-Model': model,
          'X-Gemini-Key': apiKey
        },
        body: payload
      });
      if (relayRes.headers.get('X-Gemini-Relay') === '1') {
        return relayRes;
      }
    } catch {
      // Fallback sang gọi trực tiếp khi chạy local dev không bật relay worker
    }
  }

  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  return fetch(geminiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload
  });
}

export async function callGeminiJson({ apiKey, isUsingCustomKey, env, parts, temperature = 0.2 }) {
  if (!apiKey) {
    return {
      errorResponse: jsonResponse({
        error: 'Chưa có Gemini API Key. Vui lòng cấu hình GEMINI_API_KEY trên Cloudflare hoặc nhập key trong mục Cài đặt trên giao diện.'
      }, 400)
    };
  }

  const primaryModel = String(env?.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  const modelChain = buildModelChain(primaryModel);
  let res = null;

  for (let i = 0; i < modelChain.length; i++) {
    res = await requestGeminiModel(modelChain[i], apiKey, parts, temperature, env);
    if (res.ok) break;

    // Chỉ fallback khi model quá tải tạm thời (503) hoặc không khả dụng theo thế hệ khóa (404)
    if (res.status !== 404 && res.status !== 503) break;
    if (res.status === 503 && i < modelChain.length - 1) {
      await sleep(500);
    }
  }

  if (!res.ok) {
    const errText = await res.text();
    const isQuotaError = res.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(errText);
    if (isQuotaError && !isUsingCustomKey) {
      return {
        errorResponse: jsonResponse({
          error: 'Hạn mức của máy chủ đã hết.',
          code: 'SERVER_QUOTA_EXCEEDED'
        }, 429)
      };
    }
    if (res.status === 503) {
      return {
        errorResponse: jsonResponse({
          error: 'Máy chủ AI (Gemini) hiện đang quá tải tạm thời. Vui lòng thử lại sau ít phút.'
        }, 503)
      };
    }
    return {
      errorResponse: jsonResponse({
        error: `Lỗi Gemini API (${res.status}): ${errText.slice(0, 360)}`
      }, res.status)
    };
  }

  const geminiData = await res.json();
  const rawContent = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const cleaned = rawContent.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  try {
    const data = JSON.parse(cleaned);
    return { data };
  } catch {
    return {
      errorResponse: jsonResponse({
        error: 'AI trả về dữ liệu không đúng cú pháp JSON.'
      }, 502)
    };
  }
}

export function sanitizeQuestionList(rawInput) {
  const list = Array.isArray(rawInput)
    ? rawInput
    : (rawInput && Array.isArray(rawInput.questions) ? rawInput.questions : []);

  const valid = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const q = String(item.q ?? item.question ?? '').trim();
    if (!q) continue;

    const rawOpts = Array.isArray(item.a)
      ? item.a
      : (Array.isArray(item.options) ? item.options : []);

    const opts = rawOpts
      .slice(0, 8)
      .map((opt) => {
        if (typeof opt === 'string') {
          return { text: opt.trim(), correct: false, explanation: '' };
        }
        return {
          text: String(opt?.text ?? '').trim(),
          correct: Boolean(opt?.correct),
          explanation: String(opt?.explanation ?? '').trim()
        };
      })
      .filter((opt) => opt.text.length > 0);

    if (opts.length < 2) continue;

    let correctIdx = opts.findIndex((opt) => opt.correct);
    if (correctIdx === -1 && (item.correct !== undefined || item.answer !== undefined)) {
      const hint = String(item.correct ?? item.answer ?? '').trim().toUpperCase();
      if (/^[A-H]$/.test(hint)) {
        const mapped = hint.charCodeAt(0) - 65;
        if (mapped >= 0 && mapped < opts.length) correctIdx = mapped;
      }
    }

    if (correctIdx === -1) continue;

    const normalizedOpts = opts.map((opt, idx) => ({
      text: opt.text,
      ...(idx === correctIdx ? { correct: true } : {}),
      explanation: opt.explanation
    }));

    valid.push({ q, a: normalizedOpts });
  }

  return valid;
}
