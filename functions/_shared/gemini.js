const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_GEMINI_MODELS = ['gemini-3.5-flash'];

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

export async function parseJsonBodyWithLimit(request, maxBytes) {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return {
      errorResponse: jsonResponse({ error: 'Dữ liệu gửi lên vượt quá giới hạn cho phép.' }, 413)
    };
  }

  let rawBody;
  try {
    rawBody = await request.text();
  } catch {
    return {
      errorResponse: jsonResponse({ error: 'Không thể đọc dữ liệu gửi lên.' }, 400)
    };
  }

  if (!rawBody || !rawBody.trim()) {
    return {
      errorResponse: jsonResponse({ error: 'Dữ liệu gửi lên trống.' }, 400)
    };
  }

  if (new TextEncoder().encode(rawBody).length > maxBytes) {
    return {
      errorResponse: jsonResponse({ error: 'Dữ liệu gửi lên vượt quá giới hạn cho phép.' }, 413)
    };
  }

  try {
    return { data: JSON.parse(rawBody) };
  } catch {
    return {
      errorResponse: jsonResponse({ error: 'Dữ liệu gửi lên không đúng định dạng JSON.' }, 400)
    };
  }
}

export async function checkIpRateLimit(request, env, scope, rules) {
  // # wsr-debt: KV rate-limit is eventually consistent under concurrent bursts; ceiling=100 req/min/IP, upgrade=Cloudflare WAF Rate Limiting or Durable Object counter.
  const ip = (request.headers.get('CF-Connecting-IP') || '').trim();
  if (!ip || !env?.QUIZ_KV || !Array.isArray(rules) || rules.length === 0) return null;

  const nowMs = Date.now();
  const entries = [];
  for (const rule of rules) {
    const bucket = Math.floor(nowMs / (rule.windowSec * 1000));
    const rateKey = `ratelimit:${scope}:${rule.name}:${ip}:${bucket}`;
    const current = Number(await env.QUIZ_KV.get(rateKey)) || 0;
    if (current >= rule.max) {
      return jsonResponse({ error: rule.message }, 429);
    }
    entries.push({ rateKey, next: current + 1, ttl: rule.windowSec + 60 });
  }

  await Promise.all(
    entries.map((entry) =>
      env.QUIZ_KV.put(entry.rateKey, String(entry.next), {
        expirationTtl: entry.ttl
      })
    )
  );
  return null;
}

export function resolveApiKey(customApiKey, env) {
  const cleanCustom = typeof customApiKey === 'string' ? customApiKey.trim() : '';
  if (cleanCustom.length > 0) {
    return { apiKey: cleanCustom, isUsingCustomKey: true };
  }

  const envKey = String(env?.GEMINI_API_KEY || '').trim();
  return { apiKey: envKey, isUsingCustomKey: false };
}

async function requestGeminiModel(model, apiKey, parts, temperature, env, { maxOutputTokens = 8192, responseMimeType = 'application/json' } = {}) {
  const generationConfig = {
    temperature,
    maxOutputTokens
  };
  if (responseMimeType) {
    generationConfig.responseMimeType = responseMimeType;
  }
  const payload = JSON.stringify({
    contents: [{ parts }],
    generationConfig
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

  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  return fetch(geminiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: payload
  });
}

function stripCodeFences(text) {
  return String(text || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function rescueTruncatedJsonArray(text) {
  const start = text.indexOf('[');
  if (start === -1) return null;

  let inString = false;
  let escaped = false;
  let braceDepth = 0;
  let lastCompleteObjectEnd = -1;

  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      braceDepth++;
    } else if (ch === '}') {
      if (braceDepth > 0) braceDepth--;
      if (braceDepth === 0) lastCompleteObjectEnd = i;
    }
  }

  if (lastCompleteObjectEnd === -1) return null;
  const candidate = `${text.slice(start, lastCompleteObjectEnd + 1)}]`.replace(/,\s*([\]}])/g, '$1');
  return tryParseJson(candidate);
}

export function parseGeminiJson(rawText) {
  const cleaned = stripCodeFences(rawText);
  if (!cleaned) return null;

  const direct = tryParseJson(cleaned);
  if (direct !== null) return direct;

  const noTrailingComma = cleaned.replace(/,\s*([\]}])/g, '$1');
  const parsedNoComma = tryParseJson(noTrailingComma);
  if (parsedNoComma !== null) return parsedNoComma;

  const arrStart = noTrailingComma.indexOf('[');
  const arrEnd = noTrailingComma.lastIndexOf(']');
  if (arrStart !== -1 && arrEnd > arrStart) {
    const sliced = tryParseJson(noTrailingComma.slice(arrStart, arrEnd + 1));
    if (sliced !== null) return sliced;
  }

  const objStart = noTrailingComma.indexOf('{');
  const objEnd = noTrailingComma.lastIndexOf('}');
  if (objStart !== -1 && objEnd > objStart) {
    const sliced = tryParseJson(noTrailingComma.slice(objStart, objEnd + 1));
    if (sliced !== null) return sliced;
  }

  return rescueTruncatedJsonArray(noTrailingComma);
}

function isInvalidApiKeyError(statusCode, errText = '') {
  if (statusCode === 401 || statusCode === 403) return true;
  if (statusCode === 400 && /API_KEY_INVALID|API key not valid|invalid api key/i.test(errText)) {
    return true;
  }
  return false;
}

/**
 * Kiểm tra nhanh tính hợp lệ của Gemini API Key bằng một request tối thiểu qua relay/direct.
 * Không ràng buộc tiền tố (hỗ trợ cả AIza..., AQ.Ab8... và các định dạng mới của Google).
 */
export async function verifyGeminiApiKey(rawApiKey, env) {
  const cleanKey = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';
  if (!cleanKey || cleanKey.length < 20 || /\s/.test(cleanKey) || !/^[\x21-\x7E]+$/.test(cleanKey)) {
    return {
      valid: false,
      status: 400,
      error: 'Định dạng API Key không hợp lệ (không chứa khoảng trắng, dấu tiếng Việt và tối thiểu 20 ký tự).'
    };
  }

  const primaryModel = String(env?.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  const models = buildModelChain(primaryModel);
  let lastRes = null;

  for (const model of models) {
    lastRes = await requestGeminiModel(
      model,
      cleanKey,
      [{ text: 'Reply OK' }],
      0,
      env,
      { maxOutputTokens: 8, responseMimeType: null }
    );
    if (lastRes.ok) {
      return { valid: true, status: 200 };
    }
    if (lastRes.status === 404) {
      continue;
    }
    break;
  }

  const statusCode = lastRes?.status || 503;
  const errText = lastRes ? await lastRes.text() : '';

  if (statusCode === 429 || statusCode === 503) {
    return {
      valid: true,
      status: statusCode,
      warning: 'API Key hợp lệ nhưng hiện đang chạm hạn mức tạm thời hoặc máy chủ Google đang bận.'
    };
  }

  if (isInvalidApiKeyError(statusCode, errText)) {
    return {
      valid: false,
      status: 400,
      error: 'API Key không hợp lệ hoặc chưa được cấp quyền sử dụng Gemini API.'
    };
  }

  return {
    valid: false,
    status: statusCode,
    error: `Không thể xác thực API Key (mã lỗi ${statusCode}). Vui lòng kiểm tra lại.`
  };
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
  const activeModels = buildModelChain(primaryModel);
  const retryDelaysMs = [800, 1500];
  let res = null;
  let lastOverloadRes = null;

  for (let round = 0; round < 2 && activeModels.length > 0; round++) {
    for (let i = 0; i < activeModels.length; i++) {
      const model = activeModels[i];
      res = await requestGeminiModel(model, apiKey, parts, temperature, env);
      if (res.ok) break;

      if (res.status === 404) {
        activeModels.splice(i, 1);
        i--;
        continue;
      }

      if (res.status === 503) {
        lastOverloadRes = res;
        continue;
      }

      // Các lỗi khác (400, 401, 403, 429...) dừng ngay, không retry/fallback
      round = 2;
      break;
    }

    if (res?.ok || round >= 1 || activeModels.length === 0) break;
    await sleep(retryDelaysMs[round] || 800);
  }

  if (res && !res.ok && res.status === 404 && lastOverloadRes) {
    res = lastOverloadRes;
  }

  if (!res || !res.ok) {
    const statusCode = res?.status || 503;
    const errText = res ? await res.text() : '';
    const isQuotaError = statusCode === 429 || /RESOURCE_EXHAUSTED|quota/i.test(errText);
    if (isQuotaError && !isUsingCustomKey) {
      return {
        errorResponse: jsonResponse({
          error: 'Hạn mức của máy chủ đã hết.',
          code: 'SERVER_QUOTA_EXCEEDED'
        }, 429)
      };
    }
    if (statusCode === 503) {
      return {
        errorResponse: jsonResponse({
          error: 'Máy chủ AI (Gemini) hiện đang quá tải tạm thời. Vui lòng thử lại sau ít phút.'
        }, 503)
      };
    }
    if (isInvalidApiKeyError(statusCode, errText)) {
      return {
        errorResponse: jsonResponse({
          error: isUsingCustomKey
            ? 'API Key cá nhân không hợp lệ hoặc đã bị thu hồi. Vui lòng kiểm tra lại hoặc xóa key trong mục Cài đặt.'
            : 'API Key của máy chủ không hợp lệ hoặc chưa được cấp quyền.'
        }, 401)
      };
    }
    const safeStatus = statusCode >= 400 && statusCode < 600 ? statusCode : 502;
    return {
      errorResponse: jsonResponse({
        error: `Lỗi kết nối máy chủ AI (mã lỗi ${safeStatus}). Vui lòng thử lại sau.`
      }, safeStatus)
    };
  }

  const geminiData = await res.json();
  const responseParts = Array.isArray(geminiData?.candidates?.[0]?.content?.parts)
    ? geminiData.candidates[0].content.parts
    : [];
  const rawContent = responseParts
    .filter((p) => !p?.thought && typeof p?.text === 'string')
    .map((p) => p.text)
    .join('\n');

  const data = parseGeminiJson(rawContent);
  if (data !== null) {
    return { data };
  }

  return {
    errorResponse: jsonResponse({
      error: 'AI trả về dữ liệu không đúng cú pháp JSON.'
    }, 502)
  };
}

function normalizeOptionKey(text) {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,;:!?]+$/g, '')
    .trim();
}

export function hasDuplicateOptions(opts) {
  const seen = new Set();
  for (const opt of opts) {
    const key = normalizeOptionKey(opt?.text);
    if (!key) continue;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

export function sanitizeQuestionList(rawInput, { rejectDuplicateOptions = false, minOptions = 2 } = {}) {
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

    if (opts.length < minOptions) continue;
    if (rejectDuplicateOptions && hasDuplicateOptions(opts)) continue;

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
