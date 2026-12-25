import {
  jsonResponse,
  resolveApiKey,
  callGeminiJson,
  sanitizeQuestionList,
  parseJsonBodyWithLimit,
  checkIpRateLimit
} from '../_shared/gemini.js';

const MAX_OCR_BASE64_LENGTH = 14 * 1024 * 1024; // ~10MB binary (ảnh nén hoặc PDF)
const MAX_OCR_BODY_BYTES = 15 * 1024 * 1024;
const OCR_RATE_RULES_SERVER = [
  { name: 'short', windowSec: 600, max: 15, message: 'Bạn đã gửi quá nhiều yêu cầu OCR trong 10 phút qua. Vui lòng thử lại sau ít phút hoặc dùng API Key cá nhân.' },
  { name: 'day', windowSec: 86400, max: 60, message: 'Đã đạt giới hạn 60 lượt AI/OCR dùng chung mỗi ngày. Vui lòng nhập Gemini API Key cá nhân trong mục Cài đặt.' }
];
const OCR_RATE_RULES_CUSTOM = [
  { name: 'short', windowSec: 600, max: 40, message: 'Tần suất gọi OCR quá nhanh. Vui lòng thử lại sau ít phút.' }
];

export async function onRequestPost({ request, env }) {
  try {
    const parsedBody = await parseJsonBodyWithLimit(request, MAX_OCR_BODY_BYTES);
    if (parsedBody.errorResponse) return parsedBody.errorResponse;
    const data = parsedBody.data;
    const { imageBase64, mimeType = 'image/jpeg', customApiKey } = data || {};
    const { apiKey, isUsingCustomKey } = resolveApiKey(customApiKey, env);

    const rateLimitErr = await checkIpRateLimit(
      request,
      env,
      isUsingCustomKey ? 'ai-custom' : 'ai-server',
      isUsingCustomKey ? OCR_RATE_RULES_CUSTOM : OCR_RATE_RULES_SERVER
    );
    if (rateLimitErr) return rateLimitErr;

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return jsonResponse({ error: 'Không nhận được dữ liệu tệp để bóc tách.' }, 400);
    }

    const cleanBase64 = imageBase64.replace(/^data:[a-zA-Z0-9.+/-]+;base64,/, '').trim();
    if (!cleanBase64 || cleanBase64.length > MAX_OCR_BASE64_LENGTH) {
      return jsonResponse({ error: 'Dung lượng tệp quá lớn (tối đa ~10MB).' }, 413);
    }

    const safeMime = /^(?:image\/(?:jpeg|png|webp)|application\/pdf)$/i.test(mimeType)
      ? mimeType.toLowerCase()
      : 'image/jpeg';

    const promptText = `Bạn là chuyên gia OCR và số hóa đề thi trắc nghiệm theo chuẩn hệ thống DEC.
Nhiệm vụ: Phân tích tài liệu (ảnh hoặc PDF) và bóc tách toàn bộ câu hỏi và đáp án thành JSON mảng đúng chuẩn DEC.

# QUY TẮC BẮT BUỘC:
1. CHỈ TRẢ VỀ DUY NHẤT 01 MẢNG JSON HỢP LỆ. Không thêm chữ nào khác ngoài JSON.
2. Mỗi câu trắc nghiệm có từ 2 đến 4 đáp án (ưu tiên chuẩn 4 đáp án A, B, C, D như trong ảnh).
3. Đúng duy nhất 1 đáp án có thuộc tính "correct": true (nếu ảnh chưa khoanh đáp án, hãy giải câu hỏi chính xác để đánh dấu "correct": true).
4. Mọi đáp án đều phải có thuộc tính "explanation" (giải thích ngắn gọn vì sao đúng hoặc vì sao sai).
5. Giữ nguyên tiếng Việt/tiếng Anh nguyên gốc có dấu chuẩn xác.

CẤU TRÚC JSON:
[
  {
    "q": "Nội dung câu hỏi trích xuất từ ảnh",
    "a": [
      { "text": "Phương án đúng", "correct": true, "explanation": "Giải thích chi tiết vì sao đúng." },
      { "text": "Phương án sai 1", "explanation": "Giải thích chi tiết vì sao sai." },
      { "text": "Phương án sai 2", "explanation": "Giải thích chi tiết vì sao sai." },
      { "text": "Phương án sai 3", "explanation": "Giải thích chi tiết vì sao sai." }
    ]
  }
]`;

    const result = await callGeminiJson({
      apiKey,
      isUsingCustomKey,
      env,
      parts: [
        { text: promptText },
        {
          inlineData: {
            mimeType: safeMime,
            data: cleanBase64
          }
        }
      ],
      temperature: 0.1
    });

    if (result.errorResponse) return result.errorResponse;

    const questions = sanitizeQuestionList(result.data);
    return jsonResponse({ success: true, questions });
  } catch {
    return jsonResponse({ error: 'Lỗi server OCR.' }, 500);
  }
}
