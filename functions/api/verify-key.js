import {
  jsonResponse,
  verifyGeminiApiKey,
  parseJsonBodyWithLimit,
  checkIpRateLimit
} from '../_shared/gemini.js';

const MAX_VERIFY_BODY_BYTES = 4 * 1024;
const VERIFY_RATE_RULES = [
  { name: 'short', windowSec: 600, max: 15, message: 'Bạn đã thử xác thực API Key quá nhiều lần. Vui lòng thử lại sau ít phút.' }
];

export async function onRequestPost({ request, env }) {
  try {
    const rateLimitErr = await checkIpRateLimit(request, env, 'verify-key', VERIFY_RATE_RULES);
    if (rateLimitErr) return rateLimitErr;

    const parsedBody = await parseJsonBodyWithLimit(request, MAX_VERIFY_BODY_BYTES);
    if (parsedBody.errorResponse) return parsedBody.errorResponse;

    const apiKey = typeof parsedBody.data?.apiKey === 'string' ? parsedBody.data.apiKey : '';
    const result = await verifyGeminiApiKey(apiKey, env);
    return jsonResponse(result, result.valid ? 200 : result.status || 400);
  } catch {
    return jsonResponse({
      valid: false,
      error: 'Lỗi kiểm tra API Key. Vui lòng thử lại sau.'
    }, 500);
  }
}
