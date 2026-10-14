export async function onRequestGet({ params, env }) {
  const { id } = params;
  if (!id) {
    return new Response('Thiếu mã bài trắc nghiệm.', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  if (!env.QUIZ_KV) {
    return new Response('Hệ thống chưa kết nối KV namespace.', { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  const html = await env.QUIZ_KV.get(id);
  if (!html) {
    const notFoundHtml = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>404 - Không tìm thấy bài thi</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0b0f19; color: #f8fafc; }
    .card { background: #161e2e; padding: 2.5rem; border-radius: 1.25rem; border: 1px solid #273549; text-align: center; max-width: 440px; box-shadow: 0 20px 40px rgba(0,0,0,0.5); }
    h1 { color: #f43f5e; margin: 0 0 1rem; font-size: 1.75rem; }
    p { color: #94a3b8; font-size: 0.95rem; line-height: 1.6; margin-bottom: 1.5rem; }
    code { background: #0f172a; padding: 0.2rem 0.5rem; border-radius: 0.375rem; color: #38bdf8; font-weight: bold; }
    a { display: inline-block; background: #2563eb; color: #fff; padding: 0.75rem 1.5rem; border-radius: 0.75rem; text-decoration: none; font-weight: 600; transition: 0.2s; }
    a:hover { background: #1d4ed8; }
  </style>
</head>
<body>
  <div class="card">
    <h1>404 - Không tìm thấy</h1>
    <p>Bài trắc nghiệm với mã <code>${id}</code> không tồn tại hoặc đã được gỡ bỏ khỏi hệ thống.</p>
    <a href="/">← Quay lại QuickQuiz</a>
  </div>
</body>
</html>`;
    return new Response(notFoundHtml, {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
  }

  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=86400'
    }
  });
}
