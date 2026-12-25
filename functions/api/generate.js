import {
  jsonResponse,
  resolveApiKey,
  callGeminiJson,
  sanitizeQuestionList,
  parseJsonBodyWithLimit,
  checkIpRateLimit
} from '../_shared/gemini.js';

const MAX_GENERATE_INPUT_CHARS = 15000;
const MAX_GENERATE_BODY_BYTES = 128 * 1024;
const AI_RATE_RULES_SERVER = [
  { name: 'short', windowSec: 600, max: 15, message: 'Bạn đã gửi quá nhiều yêu cầu AI trong 10 phút qua. Vui lòng thử lại sau ít phút hoặc dùng API Key cá nhân.' },
  { name: 'day', windowSec: 86400, max: 60, message: 'Đã đạt giới hạn 60 lượt AI dùng chung mỗi ngày. Vui lòng nhập Gemini API Key cá nhân trong mục Cài đặt.' }
];
const AI_RATE_RULES_CUSTOM = [
  { name: 'short', windowSec: 600, max: 40, message: 'Tần suất gọi AI quá nhanh. Vui lòng thử lại sau ít phút.' }
];

export async function onRequestPost({ request, env }) {
  try {
    const parsedBody = await parseJsonBodyWithLimit(request, MAX_GENERATE_BODY_BYTES);
    if (parsedBody.errorResponse) return parsedBody.errorResponse;
    const data = parsedBody.data;
    const { text, questionCount = 10, customApiKey, topic, existingQuestions, mode = 'generate' } = data || {};
    const { apiKey, isUsingCustomKey } = resolveApiKey(customApiKey, env);

    const rateLimitErr = await checkIpRateLimit(
      request,
      env,
      isUsingCustomKey ? 'ai-custom' : 'ai-server',
      isUsingCustomKey ? AI_RATE_RULES_CUSTOM : AI_RATE_RULES_SERVER
    );
    if (rateLimitErr) return rateLimitErr;
    const safeCount = Math.min(Math.max(1, Number(questionCount) || 10), 25);

    if (!text || typeof text !== 'string' || !text.trim()) {
      return jsonResponse({ error: 'Văn bản đầu vào trống.' }, 400);
    }

    const avoidDupNote = Array.isArray(existingQuestions) && existingQuestions.length > 0
      ? `\n- KHÔNG trùng lặp với các câu hỏi đã có sau đây:\n${existingQuestions.slice(-60).map((q, idx) => `  ${idx + 1}. ${String(q || '').slice(0, 120)}`).join('\n')}\n`
      : '';

    const taskInstruction = mode === 'normalize_exam'
      ? `Nhiệm vụ: BÓC TÁCH VÀ CHUẨN HÓA tối đa ${safeCount} câu hỏi trắc nghiệm CÓ SẴN từ đề thi/tài liệu thô của người dùng (không tự bịa câu ngoài tài liệu).
# QUY TẮC CHUẨN HÓA ĐỀ THI THÔ:
- Giữ nguyên nội dung câu hỏi và các phương án từ tài liệu nguồn; KHÔNG lấy phần đề cương lý thuyết (I. KNOWLEDGE...) hay bài tập tự luận/viết lại câu không có phương án A/B/C/D.
- Nếu là bài đọc điền từ (Cloze Test, ví dụ chỉ ghi "40. A. master B. eat C. buy D. sell"), BẮT BUỘC ghép câu văn chứa chỗ trống "(40) ___" từ đoạn văn phía trên vào trường "q" để câu hỏi có đầy đủ ngữ cảnh độc lập.
- Nếu tài liệu nguồn chưa đánh dấu đáp án đúng, hãy tự phân tích và chọn 1 đáp án đúng nhất ("correct": true) kèm giải thích ngắn gọn.`
      : `Nhiệm vụ: Dựa vào thông tin văn bản người dùng cung cấp, hãy tạo ngân hàng ${safeCount} câu hỏi trắc nghiệm chất lượng cao.`;

    const promptText = `Bạn là Question Bank Generator chuyên nghiệp theo chuẩn hệ thống DEC (Tiếng Anh thầy Đức).
${taskInstruction}

# QUY TẮC SƯ PHẠM DEC:
- BẮT BUỘC bám sát nội dung, ngôn ngữ và kiến thức trong "VĂN BẢN NGUỒN CỦA NGƯỜI DÙNG" bên dưới; nếu chủ đề tham khảo khác với văn bản nguồn, LUÔN ưu tiên tuyệt đối văn bản nguồn.
- Chủ đề tham khảo (chỉ dùng hỗ trợ nếu phù hợp với văn bản nguồn): ${String(topic || '').trim() || 'Theo ngữ cảnh tài liệu người dùng gửi'}.
- Tone: thân thiện, sư phạm, khích lệ.
- Mỗi câu trắc nghiệm có ĐÚNG 4 đáp án (tuyệt đối không tạo 5 đáp án).
- TẤT CẢ 4 đáp án trong cùng một câu hỏi PHẢI hoàn toàn khác nhau về nội dung; TUYỆT ĐỐI KHÔNG được trùng lặp, giống hệt nhau hoặc chỉ khác dấu câu/chữ hoa.
- Bắt buộc chỉ có duy nhất 1 đáp án đúng (có thuộc tính "correct": true).
- BẮT BUỘC có trường "explanation" cho mọi đáp án (cả đáp án đúng và 3 đáp án sai, giải thích rõ nguyên nhân).${avoidDupNote}
- CHỈ TRẢ VỀ DUY NHẤT 01 MẢNG JSON HỢP LỆ. KHÔNG thêm bất kỳ ghi chú hay văn bản nào ngoài JSON.

CẤU TRÚC JSON:
[
  {
    "q": "Nội dung câu hỏi trắc nghiệm?",
    "a": [
      { "text": "Phương án đúng", "correct": true, "explanation": "Chính xác! Vì..." },
      { "text": "Phương án sai 1", "explanation": "Sai vì..." },
      { "text": "Phương án sai 2", "explanation": "Sai vì..." },
      { "text": "Phương án sai 3", "explanation": "Sai vì..." }
    ]
  }
]

VĂN BẢN NGUỒN CỦA NGƯỜI DÙNG:
${text.slice(0, MAX_GENERATE_INPUT_CHARS)}`;

    const result = await callGeminiJson({
      apiKey,
      isUsingCustomKey,
      env,
      parts: [{ text: promptText }],
      temperature: 0.3
    });

    if (result.errorResponse) return result.errorResponse;

    const rawList = Array.isArray(result.data)
      ? result.data
      : (Array.isArray(result.data?.questions) ? result.data.questions : []);
    const questions = sanitizeQuestionList(rawList, {
      rejectDuplicateOptions: true,
      minOptions: 4
    });
    if (questions.length === 0) {
      return jsonResponse({
        error: 'Lỗi tạo bài bằng AI: các câu hỏi trả về bị trùng phương án hoặc thiếu đáp án hợp lệ. Vui lòng thử lại.'
      }, 422);
    }

    return jsonResponse({
      success: true,
      questions,
      rejectedCount: Math.max(0, rawList.length - questions.length),
      truncatedInput: text.length > MAX_GENERATE_INPUT_CHARS,
      sourceCharsUsed: Math.min(text.length, MAX_GENERATE_INPUT_CHARS)
    });
  } catch {
    return jsonResponse({ error: 'Lỗi server sinh câu hỏi AI.' }, 500);
  }
}
