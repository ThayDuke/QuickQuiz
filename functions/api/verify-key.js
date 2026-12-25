import { jsonResponse, verifyGeminiApiKey } from '../_shared/gemini.js';

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const apiKey = typeof body?.apiKey === 'string' ? body.apiKey : '';
    const result = await verifyGeminiApiKey(apiKey, env);
    return jsonResponse(result, result.valid ? 200 : result.status || 400);
  } catch (err) {
    return jsonResponse({
      valid: false,
      error: `Lỗi kiểm tra API Key: ${err?.message || 'Không xác định'}`
    }, 500);
  }
}
