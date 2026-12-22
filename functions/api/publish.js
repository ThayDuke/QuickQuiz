import { jsonResponse, sanitizeQuestionList } from '../_shared/gemini.js';

const MAX_PUBLISH_BYTES = 512 * 1024; // 512KB JSON (~300+ câu hỏi đầy đủ giải thích)
const MAX_QUESTIONS = 300;
const KV_TTL_SECONDS = 365 * 24 * 60 * 60; // 365 ngày
const PUBLISH_RATE_WINDOW_SEC = 600; // 10 phút
const PUBLISH_RATE_MAX_REQUESTS = 20;
const MAX_SLUG_ATTEMPTS = 5;

function generateSlug() {
  const array = new Uint8Array(6);
  crypto.getRandomValues(array);
  return Array.from(array, (byte) => byte.toString(36).padStart(2, '0')).join('').slice(0, 8);
}

async function checkPublishRateLimit(request, env) {
  const ip = (request.headers.get('CF-Connecting-IP') || '').trim();
  if (!ip || !env.QUIZ_KV) return null;

  const bucket = Math.floor(Date.now() / (PUBLISH_RATE_WINDOW_SEC * 1000));
  const rateKey = `ratelimit:publish:${ip}:${bucket}`;
  const current = Number(await env.QUIZ_KV.get(rateKey)) || 0;
  if (current >= PUBLISH_RATE_MAX_REQUESTS) {
    return jsonResponse({
      error: 'Bạn đã xuất bản quá nhiều bài thi trong thời gian ngắn. Vui lòng thử lại sau ít phút.'
    }, 429);
  }

  await env.QUIZ_KV.put(rateKey, String(current + 1), {
    expirationTtl: PUBLISH_RATE_WINDOW_SEC + 60
  });
  return null;
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.QUIZ_KV) {
      return jsonResponse({
        error: 'Chưa cấu hình Cloudflare KV namespace QUIZ_KV. Vui lòng liên kết KV trong Cloudflare Pages Settings.'
      }, 500);
    }

    const rateLimitErr = await checkPublishRateLimit(request, env);
    if (rateLimitErr) return rateLimitErr;

    const rawBody = await request.text();
    if (!rawBody || rawBody.length > MAX_PUBLISH_BYTES) {
      return jsonResponse({ error: 'Dữ liệu đề thi trống hoặc vượt quá giới hạn 512KB.' }, 413);
    }

    let data;
    try {
      data = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: 'Dữ liệu gửi lên không đúng định dạng JSON.' }, 400);
    }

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
      createdAt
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
      questionsCount: cleanQuestions.length
    });
  } catch (err) {
    return jsonResponse({ error: err.message || 'Lỗi lưu trữ bài thi.' }, 500);
  }
}
