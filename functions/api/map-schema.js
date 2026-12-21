import { jsonResponse, resolveApiKey, callGeminiJson } from '../_shared/gemini.js';

export async function onRequestPost({ request, env }) {
  try {
    const data = await request.json();
    const { sampleRows, sheetName = '', customApiKey } = data || {};
    const { apiKey, isUsingCustomKey } = resolveApiKey(customApiKey, env);

    if (!Array.isArray(sampleRows) || sampleRows.length === 0) {
      return jsonResponse({ error: 'Thiếu dữ liệu mẫu để phân tích cấu trúc bảng.' }, 400);
    }

    const compactRows = sampleRows.slice(0, 10).map((row, rIdx) => ({
      rowIndex: rIdx,
      cells: (Array.isArray(row) ? row : []).slice(0, 20).map((cell, cIdx) => ({
        col: cIdx,
        val: String(cell ?? '').trim().slice(0, 160)
      }))
    }));

    const promptText = `Bạn là chuyên gia phân tích cấu trúc bảng dữ liệu trắc nghiệm (Excel Schema Mapper).
Nhiệm vụ: Quan sát 10 dòng đầu tiên của sheet "${String(sheetName || 'Sheet1').slice(0, 80)}" và xác định chính xác chỉ số dòng/cột (0-based) để trích xuất câu hỏi trắc nghiệm.

# QUY TẮC NGHIÊM NGẶT:
1. Chỉ đặt "isQuestionTable": true nếu đây thực sự là bảng câu hỏi trắc nghiệm có cột câu hỏi, ít nhất 2 cột phương án lựa chọn, và có cột đáp án đúng (hoặc quy tắc đáp án rõ ràng).
2. Không nhầm cột Mã câu / STT / Mức độ / Mã tài liệu thành câu hỏi hoặc phương án.
3. Nếu đây là văn bản tự do, ghi chú, hoặc thiếu cột đáp án đúng rõ ràng -> đặt "isQuestionTable": false.
4. CHỈ TRẢ VỀ DUY NHẤT 01 OBJECT JSON HỢP LỆ theo mẫu sau, không thêm văn bản ngoài JSON:

{
  "isQuestionTable": true,
  "headerRowIndex": 1,
  "dataStartRow": 2,
  "questionCol": 3,
  "optionCols": [4, 5, 6, 7],
  "correctCol": 8,
  "explanationCol": -1,
  "reason": "Giải thích ngắn gọn"
}

DỮ LIỆU MẪU (0-based):
${JSON.stringify(compactRows)}`;

    const result = await callGeminiJson({
      apiKey,
      isUsingCustomKey,
      env,
      parts: [{ text: promptText }],
      temperature: 0.1
    });

    if (result.errorResponse) return result.errorResponse;

    return jsonResponse({ schema: result.data });
  } catch (err) {
    return jsonResponse({ error: err.message || 'Lỗi phân tích schema Excel.' }, 500);
  }
}
