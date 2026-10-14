export async function onRequestPost({ request, env }) {
  try {
    const data = await request.json();
    const { text, questionCount = 10, customApiKey, topic } = data;
    const apiKey = customApiKey || env.GEMINI_API_KEY;

    if (!apiKey) {
      return new Response(JSON.stringify({
        error: 'Chưa có Gemini API Key. Vui lòng cấu hình GEMINI_API_KEY trên Cloudflare hoặc nhập key trong mục Cài đặt trên giao diện.'
      }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    if (!text || typeof text !== 'string' || !text.trim()) {
      return new Response(JSON.stringify({ error: 'Văn bản đầu vào trống.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`;

    const promptText = `Bạn là Question Bank Generator chuyên nghiệp theo chuẩn hệ thống DEC (Tiếng Anh thầy Đức).
Nhiệm vụ: Dựa vào thông tin văn bản người dùng cung cấp, hãy tạo ngân hàng ${questionCount} câu hỏi trắc nghiệm chất lượng cao.

# QUY TẮC SƯ PHẠM DEC:
- Chủ đề: ${topic || 'Theo ngữ cảnh tài liệu người dùng gửi'}.
- Tone: thân thiện, sư phạm, khích lệ.
- Mỗi câu trắc nghiệm có đúng 4 đáp án.
- Bắt buộc chỉ có duy nhất 1 đáp án đúng (có thuộc tính "correct": true).
- BẮT BUỘC có trường "explanation" cho mọi đáp án (cả đáp án đúng và 3 đáp án sai, giải thích rõ nguyên nhân).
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
${text.slice(0, 15000)}`;

    const body = {
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        temperature: 0.3,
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
      return new Response(JSON.stringify({ error: `Lỗi Gemini API: ${errText}` }), {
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
    return new Response(JSON.stringify({ error: err.message || 'Lỗi server sinh câu hỏi AI.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
}
