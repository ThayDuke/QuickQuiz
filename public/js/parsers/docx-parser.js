/**
 * QuickQuiz Word Parser (.docx)
 * Nạp động (lazy-load) thư viện Mammoth.js chỉ khi người dùng mở file Word
 */

let mammothLoadPromise = null;

function ensureMammothLoaded() {
  if (window.mammoth) {
    return Promise.resolve(window.mammoth);
  }
  if (mammothLoadPromise) {
    return mammothLoadPromise;
  }

  mammothLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = './js/vendor/mammoth.browser.min.js';
    script.async = true;
    script.onload = () => {
      if (window.mammoth) {
        resolve(window.mammoth);
      } else {
        mammothLoadPromise = null;
        reject(new Error('Không khởi tạo được thư viện Mammoth.js.'));
      }
    };
    script.onerror = () => {
      mammothLoadPromise = null;
      reject(new Error('Không thể tải thư viện đọc Word (Mammoth.js).'));
    };
    document.head.appendChild(script);
  });

  return mammothLoadPromise;
}

const MARK_OPEN = '[[MARK]]';
const MARK_CLOSE = '[[/MARK]]';
const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, tr';

function isEmphasizedElement(el) {
  const tag = el.tagName;
  if (tag === 'U' || tag === 'STRONG' || tag === 'B' || tag === 'MARK') {
    return true;
  }
  const style = (el.getAttribute('style') || '').toLowerCase();
  return /text-decoration[^;]*underline/.test(style) || /font-weight\s*:\s*(?:bold|[6-9]00)/.test(style);
}

function serializeNodeWithMarks(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.nodeValue || '';
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return '';
  }
  if (node.tagName === 'BR') {
    return '\n';
  }
  const inner = Array.from(node.childNodes).map(serializeNodeWithMarks).join('');
  if (!inner.trim()) return inner;
  if (isEmphasizedElement(node) && !inner.includes(MARK_OPEN)) {
    return `${MARK_OPEN}${inner}${MARK_CLOSE}`;
  }
  return inner;
}

export function extractMarkedTextFromDocxHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const blocks = Array.from(doc.body.querySelectorAll(BLOCK_SELECTOR))
    .filter((el) => !el.parentElement?.closest('tr') || el.tagName === 'TR');

  const lines = [];
  for (const block of blocks) {
    if (block.tagName === 'TR') {
      const cells = Array.from(block.querySelectorAll('th, td'))
        .map((cell) => serializeNodeWithMarks(cell).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      if (cells.length > 0) lines.push(cells.join('\t'));
      continue;
    }
    const line = serializeNodeWithMarks(block).replace(/\u00a0/g, ' ').trim();
    if (line) lines.push(line);
  }

  const markedText = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const text = markedText.replace(/\[\[\/?MARK\]\]/g, '');
  return { text, markedText };
}

export async function parseDocxFile(file) {
  const mammoth = await ensureMammothLoaded();
  const arrayBuffer = await file.arrayBuffer();
  const [rawResult, htmlResult] = await Promise.all([
    mammoth.extractRawText({ arrayBuffer }),
    mammoth.convertToHtml({ arrayBuffer }).catch(() => null)
  ]);

  if (htmlResult?.value) {
    const extracted = extractMarkedTextFromDocxHtml(htmlResult.value);
    if (extracted.text) {
      return extracted;
    }
  }

  const rawText = (rawResult.value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  return { text: rawText, markedText: rawText };
}
