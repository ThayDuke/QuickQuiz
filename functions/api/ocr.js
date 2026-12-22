import { jsonResponse, resolveApiKey, callGeminiJson, sanitizeQuestionList } from '../_shared/gemini.js';

const MAX_OCR_BASE64_LENGTH = 14 * 1024 * 1024; // ~10MB binary (ảnh nén hoặc PDF)

export async function onRequestPost({ request, env }) {
  try {
    const data = await request.json();
    const { imageBase64, mimeType = 'image/jpeg', customApiKey } = data || {};
    const { apiKey, isUsingCustomKey } = resolveApiKey(customApiKey, env);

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
  } catch (err) {
    return jsonResponse({ error: err.message || 'Lỗi server OCR.' }, 500);
  }
}
