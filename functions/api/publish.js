export async function onRequestPost({ request, env }) {
  try {
    const data = await request.json();
    const { title, html, questionsCount } = data;
    if (!html || typeof html !== 'string') {
      return new Response(JSON.stringify({ error: 'Nội dung HTML không hợp lệ.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    if (!env.QUIZ_KV) {
      return new Response(JSON.stringify({
        error: 'Chưa cấu hình Cloudflare KV namespace QUIZ_KV. Vui lòng liên kết KV trong Cloudflare Pages Settings.'
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    // Sinh mã ngẫu nhiên 8 ký tự cho bài Quiz
    const array = new Uint8Array(5);
    crypto.getRandomValues(array);
    const slug = Array.from(array, byte => byte.toString(36).padStart(2, '0')).join('').slice(0, 8);

    const metadata = {
      title: (title || 'DEC Quiz').trim(),
      questionsCount: questionsCount || 0,
      createdAt: new Date().toISOString()
    };

    // Lưu bài thi vào Cloudflare KV (hết hạn sau 365 ngày nếu cần)
    await env.QUIZ_KV.put(slug, html, { metadata });

    const host = request.headers.get('host') || 'quickquiz.pages.dev';
    const protocol = request.headers.get('x-forwarded-proto') || 'https';
    const publicUrl = `${protocol}://${host}/q/${slug}`;

    return new Response(JSON.stringify({
      success: true,
      id: slug,
      url: publicUrl,
      title: metadata.title,
      questionsCount: metadata.questionsCount
    }), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message || 'Lỗi lưu trữ bài thi.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
}
