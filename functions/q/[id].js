import { escapeHtml, renderQuizTemplateHtml } from '../../public/js/generator/qqtemp-builder.js';

let workerCachedTemplate = null;

const QUIZ_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'"
].join('; ');

const LEGACY_HTML_CSP = `${QUIZ_CSP}; sandbox allow-scripts`;

async function getQQTempFromAssets(request, env) {
  if (workerCachedTemplate) return workerCachedTemplate;
  const assetUrl = new URL('/templates/QQTemp.html', request.url);
  const res = env.ASSETS ? await env.ASSETS.fetch(assetUrl) : await fetch(assetUrl);
  if (!res.ok) {
    throw new Error('Không thể nạp template QQTemp.html từ hệ thống.');
  }
  workerCachedTemplate = await res.text();
  return workerCachedTemplate;
}

function buildNotFoundPage(rawId) {
  const safeId = escapeHtml(String(rawId || '').slice(0, 64));
  return `<!DOCTYPE html>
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
    <p>Bài trắc nghiệm với mã <code>${safeId}</code> không tồn tại hoặc đã hết hạn lưu trữ.</p>
    <a href="/">← Quay lại QuickQuiz</a>
  </div>
</body>
</html>`;
}

export async function onRequestGet({ request, params, env }) {
  const id = String(params?.id || '').trim();
  if (!id || !/^[a-z0-9_-]{3,32}$/i.test(id)) {
    return new Response(buildNotFoundPage(id || 'không hợp lệ'), {
      status: 404,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': QUIZ_CSP
      }
    });
  }

  if (!env.QUIZ_KV) {
    return new Response('Hệ thống chưa kết nối KV namespace.', {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }

  const stored = await env.QUIZ_KV.get(id);
  if (!stored) {
    return new Response(buildNotFoundPage(id), {
      status: 404,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': QUIZ_CSP
      }
    });
  }

  const trimmed = stored.trimStart();

  // Định dạng v2 (JSON chuẩn an toàn)
  if (trimmed.startsWith('{')) {
    try {
      const payload = JSON.parse(trimmed);
      const template = await getQQTempFromAssets(request, env);
      const renderedHtml = renderQuizTemplateHtml(
        template,
        payload.title || 'DEC Quiz',
        payload.questions || [],
        { timeLimitMinutes: payload.timeLimitMinutes || 0 }
      );

      return new Response(renderedHtml, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': QUIZ_CSP,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'public, max-age=86400'
        }
      });
    } catch {
      return new Response('Lỗi dựng đề thi. Vui lòng thử lại sau.', {
        status: 500,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
  }

  // Tương thích ngược cho bản ghi HTML cũ (cô lập bằng sandbox allow-scripts để bảo vệ localStorage của origin)
  return new Response(stored, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': LEGACY_HTML_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=86400'
    }
  });
}
