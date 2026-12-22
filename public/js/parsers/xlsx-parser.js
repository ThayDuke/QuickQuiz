/**
 * QuickQuiz Excel Parser (.xlsx, .xls)
 * Nạp động (lazy-load) thư viện SheetJS chỉ khi người dùng mở file Excel
 */

let xlsxLoadPromise = null;

function ensureXlsxLoaded() {
  if (window.XLSX) {
    return Promise.resolve(window.XLSX);
  }
  if (xlsxLoadPromise) {
    return xlsxLoadPromise;
  }

  xlsxLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = './js/vendor/xlsx.full.min.js';
    script.async = true;
    script.onload = () => {
      if (window.XLSX) {
        resolve(window.XLSX);
      } else {
        xlsxLoadPromise = null;
        reject(new Error('Không khởi tạo được thư viện SheetJS (XLSX).'));
      }
    };
    script.onerror = () => {
      xlsxLoadPromise = null;
      reject(new Error('Không thể tải thư viện đọc Excel (SheetJS).'));
    };
    document.head.appendChild(script);
  });

  return xlsxLoadPromise;
}

export async function parseXlsxFile(file) {
  const XLSX = await ensureXlsxLoaded();
  const isCsv = file.name.toLowerCase().endsWith('.csv');
  const workbook = isCsv
    ? XLSX.read(await file.text(), { type: 'string' })
    : XLSX.read(await file.arrayBuffer(), { type: 'array' });

  const sheets = (workbook.SheetNames || []).map((name) => {
    const worksheet = workbook.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });
    return { name, rows };
  }).filter((s) => Array.isArray(s.rows) && s.rows.some((r) => Array.isArray(r) && r.some((c) => String(c || '').trim() !== '')));

  const primary = sheets[0] || { name: '', rows: [] };
  return {
    rows: primary.rows,
    text: primary.rows.map((r) => r.join('\t')).join('\n'),
    sheets
  };
}
