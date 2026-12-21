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

export async function parseDocxFile(file) {
  const mammoth = await ensureMammothLoaded();
  const arrayBuffer = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer });
  const rawText = result.value || '';
  return rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}
