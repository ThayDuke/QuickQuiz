import { jsonResponse, sanitizeQuestionList, parseJsonBodyWithLimit, checkIpRateLimit } from '../_shared/gemini.js';

const MAX_PUBLISH_BYTES = 512 * 1024; // 512KB JSON (~300+ câu hỏi đầy đủ giải thích)
const MAX_QUESTIONS = 300;
const KV_TTL_SECONDS = 60 * 24 * 60 * 60; // 60 ngày
const PUBLISH_RATE_RULES = [
  {
    name: 'short',
    windowSec: 600,
    max: 5,
    message: 'Bạn đã xuất bản quá nhiều bài thi trong 10 phút qua. Vui lòng thử lại sau ít phút.'
  },
  {
    name: 'day',
    windowSec: 86400,
    max: 10,
    message: 'Bạn đã đạt giới hạn 10 bài thi chia sẻ mỗi ngày. Vui lòng thử lại vào ngày mai hoặc tải file HTML offline.'
  }
];
const MAX_SLUG_ATTEMPTS = 5;

function generateRandomToken(byteLength = 24) {
  const array = new Uint8Array(byteLength);
  crypto.getRandomValues(array);
  return Array.from(array, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text) {
  const encoded = new TextEncoder().encode(String(text || ''));
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function generateSlug() {
  const array = new Uint8Array(6);
  crypto.getRandomValues(array);
  return Array.from(array, (byte) => byte.toString(36).padStart(2, '0')).join('').slice(0, 8);
}

async function verifyTurnstileIfConfigured(request, env, token) {
  const secret = String(env?.TURNSTILE_SECRET_KEY || '').trim();
  if (!secret) return null;

  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) {
    return jsonResponse({ error: 'Vui lòng hoàn thành xác minh chống spam trước khi chia sẻ.' }, 400);
  }

  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', cleanToken);
  const ip = (request.headers.get('CF-Connecting-IP') || '').trim();
  if (ip) form.set('remoteip', ip);

  const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form
  });
  const outcome = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok || !outcome.success) {
    return jsonResponse({ error: 'Xác minh chống spam không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.' }, 403);
  }
  return null;
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.QUIZ_KV) {
      return jsonResponse({
        error: 'Chưa cấu hình Cloudflare KV namespace QUIZ_KV. Vui lòng liên kết KV trong Cloudflare Pages Settings.'
      }, 500);
    }

    const parsedBody = await parseJsonBodyWithLimit(request, MAX_PUBLISH_BYTES);
    if (parsedBody.errorResponse) return parsedBody.errorResponse;
    const data = parsedBody.data;

    const turnstileErr = await verifyTurnstileIfConfigured(request, env, data?.turnstileToken);
    if (turnstileErr) return turnstileErr;

    const rateLimitErr = await checkIpRateLimit(request, env, 'publish', PUBLISH_RATE_RULES);
    if (rateLimitErr) return rateLimitErr;

    const { title, timeLimitMinutes = 0, questions } = data || {};
    if (!Array.isArray(questions) || questions.length === 0) {
      return jsonResponse({ error: 'Danh sách câu hỏi không hợp lệ (yêu cầu mảng JSON câu hỏi chuẩn).' }, 400);
    }

    if (questions.length > MAX_QUESTIONS) {
      return jsonResponse({ error: `Mỗi bài chia sẻ tối đa ${MAX_QUESTIONS} câu hỏi.` }, 400);
    }

    const cleanQuestions = sanitizeQuestionList(questions);
    if (cleanQuestions.length !== questions.length) {
      const invalidCount = questions.length - cleanQuestions.length;
      return jsonResponse({
        error: `Còn ${invalidCount} câu hỏi thiếu nội dung hoặc chưa có đáp án đúng. Vui lòng kiểm tra lại trước khi xuất bản.`
      }, 400);
    }

    const cleanTitle = String(title || 'DEC Quiz').trim().slice(0, 160) || 'DEC Quiz';
    const safeTimeLimit = Math.max(0, Math.min(999, Math.round(Number(timeLimitMinutes) || 0)));

    let slug = null;
    for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
      const candidate = generateSlug();
      const existing = await env.QUIZ_KV.get(candidate);
      if (existing === null) {
        slug = candidate;
        break;
      }
    }
    if (!slug) {
      return jsonResponse({ error: 'Hệ thống đang bận khi cấp mã bài thi. Vui lòng thử lại.' }, 503);
    }

    const createdAt = new Date().toISOString();
    const deleteToken = generateRandomToken(24);
    const deleteTokenHash = await sha256Hex(deleteToken);

    const metadata = {
      v: 2,
      title: cleanTitle,
      questionsCount: cleanQuestions.length,
      timeLimitMinutes: safeTimeLimit,
      createdAt
    };

    const kvPayload = JSON.stringify({
      v: 2,
      title: cleanTitle,
      timeLimitMinutes: safeTimeLimit,
      questions: cleanQuestions,
      createdAt,
      deleteTokenHash
    });

    await env.QUIZ_KV.put(slug, kvPayload, {
      expirationTtl: KV_TTL_SECONDS,
      metadata
    });

    const urlObj = new URL(request.url);
    const publicUrl = `${urlObj.origin}/q/${slug}`;

    return jsonResponse({
      success: true,
      id: slug,
      url: publicUrl,
      title: cleanTitle,
      questionsCount: cleanQuestions.length,
      deleteToken,
      ttlDays: Math.round(KV_TTL_SECONDS / 86400)
    });
  } catch {
    return jsonResponse({ error: 'Lỗi lưu trữ bài thi.' }, 500);
  }
}

export async function onRequestDelete({ request, env }) {
  try {
    if (!env.QUIZ_KV) {
      return jsonResponse({
        error: 'Chưa cấu hình Cloudflare KV namespace QUIZ_KV.'
      }, 500);
    }

    const parsedBody = await parseJsonBodyWithLimit(request, 4096);
    if (parsedBody.errorResponse) return parsedBody.errorResponse;
    const body = parsedBody.data;

    const cleanId = String(body?.id || '').trim();
    const cleanToken = String(body?.deleteToken || '').trim();
    if (!/^[a-z0-9_-]{3,32}$/i.test(cleanId) || !cleanToken) {
      return jsonResponse({ error: 'Thiếu mã bài thi hoặc mã thu hồi không hợp lệ.' }, 400);
    }

    const stored = await env.QUIZ_KV.get(cleanId);
    if (!stored) {
      return jsonResponse({ error: 'Bài thi không tồn tại hoặc đã bị xóa trước đó.' }, 404);
    }

    let parsed;
    try {
      parsed = JSON.parse(stored);
    } catch {
      return jsonResponse({ error: 'Bản ghi cũ không hỗ trợ thu hồi bằng token.' }, 400);
    }

    const expectedHash = String(parsed?.deleteTokenHash || '');
    const incomingHash = await sha256Hex(cleanToken);
    if (!expectedHash || !timingSafeEqualHex(expectedHash, incomingHash)) {
      return jsonResponse({ error: 'Mã thu hồi không chính xác.' }, 403);
    }

    await env.QUIZ_KV.delete(cleanId);
    return jsonResponse({ success: true, id: cleanId });
  } catch {
    return jsonResponse({ error: 'Lỗi khi thu hồi bài thi.' }, 500);
  }
}
