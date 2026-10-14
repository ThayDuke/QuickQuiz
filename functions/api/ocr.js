export async function onRequestPost({ request, env }) {
  try {
    const data = await request.json();
    const { imageBase64, mimeType = 'image/jpeg', customApiKey } = data;
    const apiKey = customApiKey || env.GEMINI_API_KEY;

    if (!apiKey) {
      return new Response(JSON.stringify({
        error: 'Chưa có Gemini API Key. Vui lòng cấu hình GEMINI_API_KEY trên Cloudflare hoặc nhập key trong mục Cài đặt trên giao diện.'
      }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    if (!imageBase64) {
      return new Response(JSON.stringify({ error: 'Không nhận được dữ liệu hình ảnh.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`;

    const promptText = `Bạn là chuyên gia OCR và số hóa đề thi trắc nghiệm theo chuẩn hệ thống DEC.
Nhiệm vụ: Phân tích ảnh và bóc tách toàn bộ câu hỏi và đáp án thành JSON mảng đúng chuẩn DEC.

# QUY TẮC BẮT BUỘC:
1. CHỈ TRẢ VỀ DUY NHẤT 01 MẢNG JSON HỢP LỆ. Không thêm chữ nào khác ngoài JSON.
2. Mỗi câu trắc nghiệm có đúng 4 đáp án (A, B, C, D).
3. Đúng duy nhất 1 đáp án có thuộc tính "correct": true.
4. Mọi đáp án đều phải có thuộc tính "explanation" (giải thích rõ ràng vì sao đúng hoặc vì sao sai). Nếu trong ảnh không có giải thích, bạn hãy tự suy luận viết giải thích ngắn gọn, dễ hiểu.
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

    const body = {
      contents: [
        {
          parts: [
            { text: promptText },
            {
              inlineData: {
                mimeType: mimeType,
                data: cleanBase64
              }
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    };

    const res = await fetch(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      const errText = await res.text();
      return new Response(JSON.stringify({ error: `Lỗi Gemini Vision API: ${errText}` }), {
        status: res.status,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    const geminiData = await res.json();
    const rawContent = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '[]';

    let parsedQuestions = [];
    try {
      const cleaned = rawContent.replace(/^```json\s*/i, '').replace(/\s*```$/i, '').trim();
      parsedQuestions = JSON.parse(cleaned);
    } catch {
      return new Response(JSON.stringify({ error: 'AI trả về dữ liệu không đúng cú pháp JSON.', raw: rawContent }), {
        status: 500,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    return new Response(JSON.stringify({ success: true, questions: parsedQuestions }), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message || 'Lỗi server OCR.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
}
